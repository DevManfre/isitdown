import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { parse } from "yaml";
import { fileConfigSchema } from "../../src/light/config/schema.ts";
import { BASE_PATH_CEILING, basePathKeys } from "../../tools/complexity-inventory.mjs";
import { INIT_CHANNELS } from "../../src/cli/init/channels.ts";
import { idFromHost, renderConfig, renderEnv, SCHEMA_LINE } from "../../src/cli/init/files.ts";
import { EXIT, parseInitArgs, runInit, searchCatalog, verifyWithCheck, type InitDeps } from "../../src/cli/init/run.ts";
import { ArgsError } from "../../src/cli/watch/args.ts";

/**
 * Roadmap 12.6: `isitdown init` driven by answers on a simulated stdin, through
 * the real readline, the real catalog and the Light edition's real `check`.
 * Only the network is faked: detection of a pasted URL and the test message.
 */
const fixture = (name: string): Promise<string> => readFile(new URL(`../fixtures/cli/init/${name}`, import.meta.url), "utf8");

interface Run {
  code: number;
  out: string;
  dir: string;
  tested: { configPath: string; env: NodeJS.ProcessEnv }[];
}

async function run(answers: readonly string[], options: { dir?: string; testOk?: boolean; endInput?: boolean } = {}): Promise<Run> {
  const dir = options.dir ?? (await mkdtemp(join(tmpdir(), "isitdown-init-")));
  const input = Readable.from(options.endInput === false ? [] : [answers.map((line) => `${line}\n`).join("")]);
  const lines = createInterface({ input, terminal: false });
  let out = "";
  const tested: Run["tested"] = [];
  const deps: InitDeps = {
    answers: lines[Symbol.asyncIterator](),
    out: (text) => (out += text),
    dir,
    env: {},
    detect: async (url) =>
      url.includes("example.com")
        ? { adapter: "statuspage", baseUrl: "https://status.example.com", probes: [] }
        : { adapter: null, baseUrl: null, probes: [] },
    verify: verifyWithCheck,
    sendTest: async (configPath, env) => {
      tested.push({ configPath, env });
      return options.testOk === false ? { ok: false, error: "401 Unauthorized" } : { ok: true };
    },
  };
  try {
    return { code: await runInit(deps), out, dir, tested };
  } finally {
    lines.close();
  }
}

const HAPPY = [
  "github", // search
  "1", // GitHub
  "https://www.cloudflarestatus.com/", // a catalog page pasted as a URL
  "status.example.com", // not in the catalog: detected
  "nosuchprovider-zzz", // no match, asked again
  "", // done
  "9", // not a channel, asked again
  "1", // Telegram
  "123456:ABC-def",
  "", // an empty credential is asked again
  "-100 42", // a value that needs quoting in .env
  "", // send the test: yes by default
];

test("three answers write the fixture config.yml and .env, check them and send a test", async () => {
  const { code, out, dir, tested } = await run(HAPPY);
  assert.equal(code, EXIT.DONE, out);
  assert.equal(await readFile(join(dir, "config.yml"), "utf8"), await fixture("config.yml"));
  assert.equal(await readFile(join(dir, ".env"), "utf8"), await fixture("env"));
  assert.equal((await stat(join(dir, ".env"))).mode & 0o777, 0o600);
  assert.match(out, /\+ GitHub \(github\)/);
  assert.match(out, /\+ Cloudflare \(cloudflare\)/);
  assert.match(out, /\+ status\.example\.com \(example\)/);
  assert.match(out, /no catalog provider matches “nosuchprovider-zzz”/);
  assert.match(out, /✓ the Light edition's check accepts the configuration/);
  assert.match(out, /✓ test message sent/);
  // The test message went out with the secrets the wizard just collected.
  assert.equal(tested.length, 1);
  assert.equal(tested[0]?.env["TELEGRAM_CHAT_ID"], "-100 42");
});

test("the email channel asks for its five settings and passes the Light edition's check", async () => {
  const email = INIT_CHANNELS.findIndex((channel) => channel.id === "email") + 1;
  const { code, out, dir, tested } = await run([
    "github",
    "1",
    "",
    String(email),
    "smtp.example.com",
    "alerts",
    "p'ss word",
    "alerts@example.com",
    "me@example.com, ops@example.com",
    "",
  ]);
  assert.equal(code, EXIT.DONE, out);
  const config = await readFile(join(dir, "config.yml"), "utf8");
  assert.match(config, /host: \$\{SMTP_HOST\}/);
  assert.doesNotMatch(config, /p'ss|example\.com, ops/);
  assert.match(await readFile(join(dir, ".env"), "utf8"), /^SMTP_PASSWORD="p'ss word"$/m);
  assert.match(out, /✓ the Light edition's check accepts the configuration/);
  assert.equal(tested[0]?.env["SMTP_TO"], "me@example.com, ops@example.com");
});

test("the written config.yml is valid against the schema and holds no secret", async () => {
  const { dir } = await run(HAPPY);
  const text = await readFile(join(dir, "config.yml"), "utf8");
  assert.ok(text.startsWith(SCHEMA_LINE));
  assert.equal(fileConfigSchema.safeParse(parse(text)).success, true);
  assert.doesNotMatch(text, /123456:ABC-def|-100 42/);
});

test("every channel the wizard offers stays within the base path's key ceiling", () => {
  const services = [
    { id: "a", name: "A", adapter: "statuspage", baseUrl: "https://a.example" },
    { id: "b", name: "B", adapter: "statuspage", baseUrl: "https://b.example" },
  ];
  for (const channel of INIT_CHANNELS) {
    const text = renderConfig(services, channel);
    const keys = basePathKeys(text);
    assert.ok(keys.length <= BASE_PATH_CEILING, `${channel.id}: ${keys.join(", ")}`);
    assert.equal(fileConfigSchema.safeParse(parse(text)).success, true, channel.id);
  }
});

test("an existing file is kept unless the operator says yes, and nothing is written", async () => {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-init-"));
  await writeFile(join(dir, "config.yml"), "mine\n");
  const { code, out } = await run(["github", "1", "", "2", "https://ntfy.sh/t", "n"], { dir });
  assert.equal(code, EXIT.FAILED);
  assert.match(out, /config\.yml already exists — replace it\? \[y\/N\]/);
  assert.equal(await readFile(join(dir, "config.yml"), "utf8"), "mine\n");
  await assert.rejects(stat(join(dir, ".env")));

  const replaced = await run(["github", "1", "", "2", "https://ntfy.sh/t", "y", "n"], { dir });
  assert.equal(replaced.code, EXIT.DONE, replaced.out);
  assert.match(await readFile(join(dir, "config.yml"), "utf8"), /ntfy:\n {4}enabled: true\n {4}topicUrl: \$\{NTFY_TOPIC_URL\}/);
  assert.equal(replaced.tested.length, 0, "the test was declined");
});

test("input that ends halfway cancels with nothing written", async () => {
  const { code, out, dir } = await run(["github", "1", "", "1", "123:abc"]);
  assert.equal(code, EXIT.FAILED);
  assert.match(out, /cancelled — nothing written/);
  await assert.rejects(stat(join(dir, "config.yml")));
  await assert.rejects(stat(join(dir, ".env")));
});

test("a provider is required, a pasted URL nobody recognises is refused, a test that fails is exit 1", async () => {
  const { code, out } = await run(["", "https://nothing-here.invalid", "github", "1", "", "5", "https://hooks.example/x", "y"], { testOk: false });
  assert.match(out, /choose at least one provider/);
  assert.match(out, /no adapter recognises https:\/\/nothing-here\.invalid/);
  assert.match(out, /✗ the test message did not get through: 401 Unauthorized/);
  assert.equal(code, EXIT.FAILED);
});

test("catalog search puts prefix matches first and stops at ten", () => {
  const catalog = ["Abc", "Xab", "Ab", ...Array.from({ length: 20 }, (_, i) => `Zab${i}`)].map((name) => ({
    id: name.toLowerCase(),
    name,
    adapter: "statuspage",
    baseUrl: `https://${name}.example`,
  }));
  const hits = searchCatalog("ab", catalog);
  assert.equal(hits.length, 10);
  assert.deepEqual(hits.slice(0, 2).map((entry) => entry.name), ["Ab", "Abc"]);
  assert.deepEqual(searchCatalog("  ", catalog), []);
});

test("ids from hosts, .env quoting and arguments", () => {
  assert.equal(idFromHost("status.example.com", new Set()), "example");
  assert.equal(idFromHost("www.foo.co", new Set(["foo"])), "foo-2");
  assert.equal(idFromHost("localhost", new Set()), "localhost");
  assert.equal(
    renderEnv(new Map([["A", "plain-1:/x"], ["B", "has space"], ["C", "it's \"q\""], ["D", "$HOME"]])),
    "A=plain-1:/x\nB='has space'\nC=\"it's \\\"q\\\"\"\nD='$HOME'\n",
  );
  assert.deepEqual(parseInitArgs([]), { dir: "." });
  assert.deepEqual(parseInitArgs(["--dir", "/srv/isitdown"]), { dir: "/srv/isitdown" });
  assert.throws(() => parseInitArgs(["--force"]), ArgsError);
  assert.throws(() => parseInitArgs(["--dir"]), ArgsError);
});
