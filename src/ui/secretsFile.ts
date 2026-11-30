import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCallback } from "node:crypto";
import { copyFile, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import type { Logger } from "../core/logger.ts";

/** Long enough for any webhook URL or bot token, short enough not to be a payload. */
const MAX_VALUE_LENGTH = 4096;
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FILE_MODE = 0o600;

/**
 * Roadmap 9.8. The first bytes of an encrypted file, so a plain one — what
 * every instance wrote before, and what one with no key still writes — is told
 * apart without guessing, and the format can change behind a new version.
 */
const ENCRYPTED_PREFIX = "isitdown-secrets:v1:";
/** Short enough to type, long enough that the key is not the weak link. */
export const MIN_KEY_LENGTH = 16;

const scrypt = promisify(scryptCallback) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;

export type SecretsLockedReason = "noKey" | "wrongKey" | "shortKey";

/**
 * The file cannot be opened with the key the environment holds. A boot error
 * rather than an empty store: starting with no credentials would silence every
 * channel, and the next save would overwrite the ones the operator still has.
 */
export class SecretsLockedError extends Error {
  readonly path: string;
  readonly reason: SecretsLockedReason;

  constructor(path: string, reason: SecretsLockedReason) {
    super(
      reason === "noKey"
        ? `${path} is encrypted but SECRETS_KEY is not set`
        : reason === "shortKey"
          ? `SECRETS_KEY must be at least ${MIN_KEY_LENGTH} characters`
          : `${path} cannot be decrypted with SECRETS_KEY or SECRETS_KEY_PREVIOUS`,
    );
    this.name = "SecretsLockedError";
    this.path = path;
    this.reason = reason;
  }
}

export interface SecretsFile {
  /**
   * Whether this file, rather than the container's environment, is where the
   * variable's value came from — the only thing `clear` is allowed to remove.
   */
  owns(name: string): boolean;
  /** All or nothing: every pair is validated before any of them is written. */
  set(values: Record<string, string>): Promise<void>;
  /** False when the file does not own the variable, in which case nothing changes. */
  clear(name: string): Promise<boolean>;
}

/**
 * The credentials an operator saved from the dashboard, kept beside the database
 * in the data volume rather than in it: the environment variable stays the one
 * way a notifier reads a secret, and the database still holds nothing but the
 * *name* of the variable (see `dbConfigSource.ts`).
 *
 * Applying an entry means writing it into the environment object the runtime was
 * built with — the same object `describeChannels` and the config source resolve
 * names against, so a save takes effect on the next request and the next poll
 * cycle with nothing to restart.
 *
 * The file wins over a variable the container already supplied. A dashboard save
 * is an explicit, later instruction than the `env_file` the container booted
 * with, and an operator who cannot override what compose injected has no way to
 * fix a wrong value from the dashboard at all. Every takeover is logged, so the
 * surprise is visible in `docker logs` rather than silent.
 *
 * Values are single-line and length-capped: the file's format is `NAME=value`
 * per line, so a value carrying a newline could otherwise forge a second entry
 * and point another channel's variable at a secret of the caller's choosing.
 *
 * With `SECRETS_KEY` set (roadmap 9.8) the same lines are stored encrypted with
 * AES-256-GCM, so a copy of the volume no longer carries every token. A plain
 * file found beside a key is encrypted at boot; a file encrypted with
 * `SECRETS_KEY_PREVIOUS` is re-encrypted with the new key. Without a key the
 * file stays plain, as before, with one warning.
 */
export async function loadSecretsFile(
  path: string,
  env: NodeJS.ProcessEnv,
  logger: Logger,
): Promise<SecretsFile> {
  const key = env["SECRETS_KEY"] === "" ? undefined : env["SECRETS_KEY"];
  const previousKey = env["SECRETS_KEY_PREVIOUS"] === "" ? undefined : env["SECRETS_KEY_PREVIOUS"];
  if (key !== undefined && key.length < MIN_KEY_LENGTH) throw new SecretsLockedError(path, "shortKey");

  const loaded = await read(path, key, previousKey, logger);
  const entries = new Map<string, string>(Object.entries(loaded.entries));
  // What the environment held before an entry overrode it, so forgetting a
  // saved credential falls back to the container's own value rather than
  // leaving the channel with nothing until the next restart.
  const overridden = new Map<string, string | undefined>();

  for (const [name, value] of entries) {
    overridden.set(name, env[name]);
    if (env[name] !== undefined && env[name] !== value) {
      logger.warn("a saved credential is overriding the variable the container supplied", { name });
    }
    env[name] = value;
  }

  let warnedPlain = false;
  function warnPlainOnce(): void {
    if (key !== undefined || warnedPlain) return;
    warnedPlain = true;
    logger.warn("saved credentials are stored unencrypted: set SECRETS_KEY to encrypt them", { path });
  }

  // Writes are serialised through one chain, each with its own temporary file:
  // two concurrent renames sharing a name let the loser fail with ENOENT after
  // the winner had already moved the file into place (fileStateStore.ts hit
  // exactly this).
  let writes = 0;
  let tail: Promise<unknown> = Promise.resolve();

  async function writeOnce(): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    const lines = [...entries].map(([name, value]) => `${name}=${value}`).join("\n");
    const plain = lines === "" ? "" : `${lines}\n`;
    const payload = key === undefined ? plain : await encrypt(plain, key);
    writes += 1;
    const temporary = join(dirname(path), `.secrets.${process.pid}.${writes}.tmp`);
    await writeFile(temporary, payload, { encoding: "utf8", mode: FILE_MODE });
    await rename(temporary, path);
  }

  function persist(): Promise<void> {
    const run = tail.then(writeOnce, writeOnce);
    tail = run.catch(() => undefined);
    return run;
  }

  if (key !== undefined && loaded.format === "plain" && entries.size > 0) {
    await migrateToEncrypted(path, entries, persist, key, logger);
  } else if (loaded.format === "previousKey") {
    await persist();
    logger.info("saved credentials re-encrypted with SECRETS_KEY: SECRETS_KEY_PREVIOUS can now be removed", { path });
  } else if (entries.size > 0) {
    warnPlainOnce();
  }

  return {
    owns: (name) => entries.has(name),

    async set(values) {
      for (const [name, value] of Object.entries(values)) {
        if (!VARIABLE_NAME.test(name)) {
          throw new Error(`"${name}" is not an environment variable name`);
        }
        if (value.trim() === "") {
          throw new Error(`${name}: a credential cannot be blank`);
        }
        if (value.length > MAX_VALUE_LENGTH) {
          throw new Error(`${name}: a credential cannot be longer than ${MAX_VALUE_LENGTH} characters`);
        }
        if (/[\r\n]/.test(value)) {
          throw new Error(`${name}: a credential cannot contain a line break`);
        }
      }

      for (const [name, value] of Object.entries(values)) entries.set(name, value);
      await persist();
      warnPlainOnce();
      for (const [name, value] of Object.entries(values)) {
        if (!overridden.has(name)) overridden.set(name, env[name]);
        env[name] = value;
      }
    },

    async clear(name) {
      if (!entries.delete(name)) return false;
      await persist();
      const before = overridden.get(name);
      overridden.delete(name);
      if (before === undefined) delete env[name];
      else env[name] = before;
      return true;
    },
  };
}

/**
 * The plain file is copied aside first and removed only once the encrypted one
 * has been read back and matches: a crash or a bug between the two leaves the
 * operator's credentials on disk, never nowhere.
 */
async function migrateToEncrypted(
  path: string,
  entries: Map<string, string>,
  persist: () => Promise<void>,
  key: string,
  logger: Logger,
): Promise<void> {
  const backup = join(dirname(path), ".secrets.env.plain-backup");
  await copyFile(path, backup);
  await persist();
  const check = parse(await decrypt(await readFile(path, "utf8"), key), path, logger);
  const same = Object.keys(check).length === entries.size && [...entries].every(([name, value]) => check[name] === value);
  if (!same) throw new Error(`${path}: the encrypted copy does not match the plain one, kept at ${backup}`);
  await unlink(backup);
  logger.info("saved credentials encrypted with SECRETS_KEY", { path });
}

type Loaded = { entries: Record<string, string>; format: "plain" | "key" | "previousKey" };

/** A hand-edited or partly-written plain file drops its unusable lines rather than refusing to boot. */
async function read(
  path: string,
  key: string | undefined,
  previousKey: string | undefined,
  logger: Logger,
): Promise<Loaded> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { entries: {}, format: "plain" };
    throw error;
  }

  if (!raw.startsWith(ENCRYPTED_PREFIX)) return { entries: parse(raw, path, logger), format: "plain" };
  if (key === undefined) throw new SecretsLockedError(path, "noKey");

  for (const [candidate, format] of [
    [key, "key"],
    [previousKey, "previousKey"],
  ] as const) {
    if (candidate === undefined) continue;
    try {
      return { entries: parse(await decrypt(raw, candidate), path, logger), format };
    } catch {
      // The authentication tag fails for any other key: try the next one.
    }
  }
  throw new SecretsLockedError(path, "wrongKey");
}

function parse(raw: string, path: string, logger: Logger): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    const name = separator === -1 ? "" : trimmed.slice(0, separator);
    if (!VARIABLE_NAME.test(name)) {
      logger.warn("skipping an unreadable line in the saved credentials file", { path });
      continue;
    }
    entries[name] = trimmed.slice(separator + 1);
  }
  return entries;
}

/**
 * `isitdown-secrets:v1:<salt>:<iv>:<tag>:<ciphertext>`, base64 each. The key is
 * a passphrase the operator chose, so it goes through scrypt with a fresh salt
 * per write rather than being used as raw key bytes.
 */
async function encrypt(plain: string, passphrase: string): Promise<string> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", await scrypt(passphrase, salt, 32), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const parts = [salt, iv, cipher.getAuthTag(), body].map((part) => part.toString("base64"));
  return `${ENCRYPTED_PREFIX}${parts.join(":")}\n`;
}

async function decrypt(raw: string, passphrase: string): Promise<string> {
  const parts = raw.trim().slice(ENCRYPTED_PREFIX.length).split(":");
  if (parts.length !== 4) throw new Error("not an encrypted secrets file");
  const [salt, iv, tag, body] = parts.map((part) => Buffer.from(part, "base64")) as [Buffer, Buffer, Buffer, Buffer];
  const decipher = createDecipheriv("aes-256-gcm", await scrypt(passphrase, salt, 32), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
}
