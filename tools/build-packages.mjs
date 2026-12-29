// The Light edition as .deb and .rpm, x64 and arm64 — ALE-150 (roadmap 10.8).
//
// The application is plain JavaScript, so one build serves both architectures;
// only the Node binary beside it differs, and that is the official one from
// nodejs.org, in the version running this script (`.nvmrc`, in the release
// workflow), checked against the release's own SHASUMS256.txt.
//
// The systemd unit is deploy/systemd/isitdown.service with its paths moved, not
// a second copy: whatever is hardened there is hardened here.
//
// CLI: node tools/build-packages.mjs [amd64] [arm64]   (default: both)
// Needs `nfpm` on PATH. Writes dist/packages/.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "dist/packages");
const stage = join(outDir, "stage");
const app = join(stage, "app");

/** nfpm's architecture name -> the one in nodejs.org's file names. */
const ARCHES = { amd64: "x64", arm64: "arm64" };

/** The repository's unit, running the packaged Node and build. */
export function packagedUnit(unit) {
  const from = "ExecStart=/usr/bin/node /opt/isitdown/dist/light/index.js";
  if (!unit.includes(`\n${from}\n`)) throw new Error(`deploy/systemd/isitdown.service no longer contains ${from}`);
  return unit.replace(`\n${from}\n`, "\nExecStart=/usr/lib/isitdown/bin/node /usr/lib/isitdown/dist/light/index.js\n");
}

async function fetchNode(arch) {
  const base = `https://nodejs.org/dist/${process.version}`;
  const name = `node-${process.version}-linux-${ARCHES[arch]}`;
  const get = async (file) => {
    const response = await fetch(`${base}/${file}`);
    if (!response.ok) throw new Error(`${base}/${file}: HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const [sums, tarball] = await Promise.all([get("SHASUMS256.txt"), get(`${name}.tar.xz`)]);
  const expected = sums.toString("utf8").split("\n").find((line) => line.endsWith(`  ${name}.tar.xz`))?.split(" ")[0];
  const actual = createHash("sha256").update(tarball).digest("hex");
  if (actual !== expected) throw new Error(`${name}.tar.xz: sha256 ${actual}, expected ${expected}`);

  const archive = join(outDir, `${name}.tar.xz`);
  await writeFile(archive, tarball);
  // Overwrites the previous architecture's binary in the staged tree.
  execFileSync("tar", ["-xJf", archive, "-C", app, "--strip-components=1", `${name}/bin/node`, `${name}/LICENSE`]);
  await rm(archive);
}

async function main(arches) {
  for (const arch of arches) {
    if (!(arch in ARCHES)) throw new Error(`unknown architecture ${arch}: expected ${Object.keys(ARCHES).join(" or ")}`);
  }
  const run = (command, args, cwd = root) => execFileSync(command, args, { cwd, stdio: "inherit" });
  const packages = join(root, "deploy/packages");

  await rm(outDir, { recursive: true, force: true });
  await mkdir(join(app, "bin"), { recursive: true });

  run("npm", ["run", "build:light"]);
  run("npm", ["run", "build:cli"]);
  for (const part of ["core", "adapters", "notifiers", "light", "cli"]) {
    await cp(join(root, "dist", part), join(app, "dist", part), { recursive: true });
  }

  await copyFile(join(root, "package.json"), join(app, "package.json"));
  await copyFile(join(root, "package-lock.json"), join(app, "package-lock.json"));
  run("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], app);
  await rm(join(app, "package-lock.json"));

  await copyFile(join(packages, "isitdown.sh"), join(app, "bin/isitdown"));
  await chmod(join(app, "bin/isitdown"), 0o755);
  for (const script of ["postinstall.sh", "preremove.sh", "postremove.sh"]) {
    await copyFile(join(packages, script), join(stage, script));
  }
  await copyFile(join(root, "config.example.yml"), join(stage, "config.example.yml"));
  await copyFile(join(root, "LICENSE"), join(stage, "LICENSE"));
  const unit = await readFile(join(root, "deploy/systemd/isitdown.service"), "utf8");
  await writeFile(join(stage, "isitdown.service"), packagedUnit(unit));

  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  for (const arch of arches) {
    await fetchNode(arch);
    for (const packager of ["deb", "rpm"]) {
      execFileSync(
        "nfpm",
        ["package", "--config", join(packages, "nfpm.yaml"), "--packager", packager, "--target", outDir],
        { cwd: stage, stdio: "inherit", env: { ...process.env, VERSION: version, ARCH: arch } },
      );
    }
  }
  await rm(stage, { recursive: true, force: true });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arches = process.argv.slice(2);
  await main(arches.length > 0 ? arches : Object.keys(ARCHES));
}
