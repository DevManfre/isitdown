import { glob, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { LineCounter, parseDocument, type Document } from "yaml";

/**
 * `include:` in `config.yml` — roadmap 11.4.
 *
 * A long fleet is easier to keep as `providers/*.yml` beside the main file, one
 * team or one concern per fragment. The rules are few and stated so the merged
 * file is never a surprise:
 *
 * - Patterns are globs relative to the folder `config.yml` is in, and may not
 *   leave it — no absolute path, no `..`, no symlink out of it.
 * - One level only: a fragment with an `include:` of its own is refused, which
 *   is also what rules out a cycle.
 * - Lists (`services`, `routing`, `recipients`) concatenate, main file first,
 *   then fragments in pattern order and file-name order within a pattern.
 * - Mappings (`notifications`, `delivery`, …) merge key by key; the same key in
 *   two files is an error naming both, as is the same scalar setting twice and
 *   the same `id` twice in a list.
 * - A pattern that matches nothing is an error: a typo here is a fleet that
 *   quietly shrank, which is what the loader exists to refuse.
 *
 * Fragments are merged before `${VAR}` substitution and validation, so the
 * merged document is checked by the one schema, and every problem it has is
 * reported against the file and line it came from.
 */

export interface ConfigSourceFile {
  /** As the operator wrote it: the main file's path, or a fragment relative to its folder. */
  name: string;
  document: Document;
  lines: LineCounter;
}

export interface Located {
  source: ConfigSourceFile;
  /** The same position, inside `source`'s own document. */
  path: PropertyKey[];
}

export interface IncludeResult {
  value: unknown;
  problems: string[];
  /** Where a path of the merged document was written. */
  locate(path: readonly PropertyKey[]): Located;
}

type Mapping = Record<string, unknown>;

const isMapping = (value: unknown): value is Mapping =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export async function resolveIncludes(path: string, root: ConfigSourceFile, value: unknown): Promise<IncludeResult> {
  /** Origin of a whole top-level key, of one list element, or of one mapping key. */
  const whole = new Map<string, ConfigSourceFile>();
  const items = new Map<string, { source: ConfigSourceFile; index: number }[]>();
  const keys = new Map<string, Map<string, ConfigSourceFile>>();

  const locate = (at: readonly PropertyKey[]): Located => {
    const [top, second, ...rest] = at;
    if (typeof top !== "string") return { source: root, path: [...at] };
    const item = typeof second === "number" ? items.get(top)?.[second] : undefined;
    if (item !== undefined) return { source: item.source, path: [top, item.index, ...rest] };
    const key = typeof second === "string" ? keys.get(top)?.get(second) : undefined;
    if (key !== undefined) return { source: key, path: [...at] };
    return { source: whole.get(top) ?? root, path: [...at] };
  };

  if (!isMapping(value) || value["include"] === undefined) return { value, problems: [], locate };

  const patterns = value["include"];
  if (!Array.isArray(patterns) || !patterns.every((pattern) => typeof pattern === "string" && pattern.trim() !== "")) {
    return { value, problems: [`config file ${path}: include must be a list of file patterns`], locate };
  }

  const problems: string[] = [];
  const dir = dirname(path);
  const realDir = await realpath(dir);
  const rootReal = await realpath(path);
  const merged: Mapping = { ...value };

  for (const [key, entry] of Object.entries(value)) {
    if (Array.isArray(entry)) items.set(key, entry.map((_, index) => ({ source: root, index })));
    else if (isMapping(entry)) keys.set(key, new Map(Object.keys(entry).map((name) => [name, root])));
  }

  const seen = new Set<string>([rootReal]);
  for (const pattern of patterns as string[]) {
    if (isAbsolute(pattern) || pattern.split(/[\\/]/).includes("..")) {
      problems.push(`config file ${path}: include "${pattern}" reaches outside ${dir}`);
      continue;
    }
    const matches: string[] = [];
    for await (const match of glob(pattern, { cwd: dir })) matches.push(match);
    matches.sort();
    if (matches.length === 0) {
      problems.push(`config file ${path}: include "${pattern}" matches no file`);
      continue;
    }

    for (const name of matches) {
      const real = await realpath(join(dir, name));
      const inside = relative(realDir, real);
      if (inside.startsWith(`..${sep}`) || inside === ".." || isAbsolute(inside)) {
        problems.push(`config file ${path}: include "${name}" reaches outside ${dir}`);
        continue;
      }
      // Two patterns naming one file, or a pattern naming the main file: merged once.
      if (seen.has(real)) continue;
      seen.add(real);

      const fragment = await readFragment(resolve(dir, name), name);
      if (typeof fragment === "string") {
        problems.push(fragment);
        continue;
      }
      merge(fragment.source, fragment.value);
    }
  }

  // The same id twice across files is the same provider configured twice.
  for (const [key, list] of Object.entries(merged)) {
    if (!Array.isArray(list)) continue;
    const firstById = new Map<string, ConfigSourceFile>();
    list.forEach((entry, index) => {
      if (!isMapping(entry) || typeof entry["id"] !== "string") return;
      const source = items.get(key)?.[index]?.source ?? root;
      const earlier = firstById.get(entry["id"]);
      if (earlier === undefined) firstById.set(entry["id"], source);
      else if (earlier !== source) {
        problems.push(`config file ${path}: ${key} id "${entry["id"]}" is in both ${earlier.name} and ${source.name}`);
      }
    });
  }

  return { value: merged, problems, locate };

  function merge(source: ConfigSourceFile, fragment: Mapping): void {
    for (const [key, entry] of Object.entries(fragment)) {
      const existing = merged[key];
      if (existing === undefined) {
        merged[key] = entry;
        whole.set(key, source);
        if (Array.isArray(entry)) items.set(key, entry.map((_, index) => ({ source, index })));
        else if (isMapping(entry)) keys.set(key, new Map(Object.keys(entry).map((name) => [name, source])));
        continue;
      }
      if (Array.isArray(existing) && Array.isArray(entry)) {
        merged[key] = [...existing, ...entry];
        items.set(key, [...(items.get(key) ?? []), ...entry.map((_, index) => ({ source, index }))]);
        continue;
      }
      if (isMapping(existing) && isMapping(entry)) {
        const owners = keys.get(key) ?? new Map<string, ConfigSourceFile>();
        const combined: Mapping = { ...existing };
        for (const [name, setting] of Object.entries(entry)) {
          const owner = owners.get(name);
          if (owner !== undefined) {
            problems.push(`config file ${path}: ${key}.${name} is set in both ${owner.name} and ${source.name}`);
            continue;
          }
          combined[name] = setting;
          owners.set(name, source);
        }
        merged[key] = combined;
        keys.set(key, owners);
        continue;
      }
      const owner = whole.get(key) ?? root;
      problems.push(`config file ${path}: ${key} is set in both ${owner.name} and ${source.name}`);
    }
  }
}

async function readFragment(
  file: string,
  name: string,
): Promise<{ source: ConfigSourceFile; value: Mapping } | string> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    return `config fragment ${name} could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
  const lines = new LineCounter();
  const document = parseDocument(raw, { lineCounter: lines });
  const syntaxError = document.errors[0];
  if (syntaxError !== undefined) return `config fragment ${name} is not valid YAML: ${syntaxError.message}`;
  const value: unknown = document.toJS();
  // An empty file is a fragment with nothing in it yet, not a mistake.
  if (value === null || value === undefined) return { source: { name, document, lines }, value: {} };
  if (!isMapping(value)) return `config fragment ${name} must be a mapping of config.yml keys`;
  if (value["include"] !== undefined) {
    return `config fragment ${name} has an include of its own: includes go one level deep, from config.yml only`;
  }
  return { source: { name, document, lines }, value };
}
