import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const alphaGsmRoot = path.join(repoRoot, "AlphaGSM");
const resourcesRoot = path.join(repoRoot, "src-tauri", "resources");
const helperNames = [
  "runtime_catalog_smoke.py", "server_mod_state_helper.py",
  "server_module_commands_helper.py", "server_settings_helper.py", "server_connection_helper.py",
  "game_requirements_helper.py",
  "first_start_helper.py",
];
const sourceOnly = process.argv.includes("--source-only") || process.env.ALPHAGSM_SOURCE_ONLY_TEST_BUILD === "1";
const packInput = process.env.ALPHAGSM_RUNTIME_PACK_DIR;
const target = `${{ darwin: "macos", win32: "windows", linux: "linux" }[process.platform]}-${{ x64: "x86_64", arm64: "aarch64" }[process.arch]}`;

// Validate before touching staged files. A desktop release never silently ships
// a source-only catalog which cannot prepare a clean computer.
let manifest;
let pack;
if (!sourceOnly) {
  if (!packInput) {
    throw new Error("Set ALPHAGSM_RUNTIME_PACK_DIR to the output of scripts/build-runtime-pack.py. Source-only bridge tests may explicitly use --source-only.");
  }
  manifest = JSON.parse(readFileSync(path.join(packInput, "manifest.json"), "utf8"));
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.packs)) throw new Error("Invalid runtime manifest");
  const matching = manifest.packs.filter((item) => item.target === target);
  if (matching.length !== 1) throw new Error(`Expected exactly one verified runtime pack for ${target}`);
  pack = matching[0];
  if (!pack.archive || path.basename(pack.archive) !== pack.archive || /[\\:]/.test(pack.archive)) throw new Error("Unsafe runtime archive path");
  const archive = path.join(packInput, pack.archive);
  if (!existsSync(archive) || statSync(archive).size !== pack.archiveBytes) throw new Error("Missing or truncated runtime pack");
  const digest = createHash("sha256").update(readFileSync(archive)).digest("hex");
  if (digest !== pack.sha256) throw new Error("Runtime pack checksum mismatch");
}

function reset(directory) {
  rmSync(directory, { force: true, recursive: true });
  mkdirSync(directory, { recursive: true });
}
const sourceRoot = path.join(resourcesRoot, "runtime", "AlphaGSM");
const helperRoot = path.join(resourcesRoot, "scripts");
reset(sourceRoot);
reset(helperRoot);
for (const name of ["alphagsm", "alphagsm.conf-template", "requirements.txt", "requirements-runtime.txt"]) {
  cpSync(path.join(alphaGsmRoot, name), path.join(sourceRoot, name));
}
cpSync(path.join(alphaGsmRoot, "src"), path.join(sourceRoot, "src"), {
  recursive: true, filter: (name) => !name.split(path.sep).includes("__pycache__") && !/\.py[co]$/.test(name),
});
for (const name of helperNames) cpSync(path.join(repoRoot, "src-tauri/scripts", name), path.join(helperRoot, name));
const packRoot = path.join(resourcesRoot, "runtime-packs");
mkdirSync(packRoot, { recursive: true });
for (const name of ["manifest.json", "SOURCE-ONLY-TEST.txt"]) rmSync(path.join(packRoot, name), { force: true });
const { readdirSync } = await import("node:fs");
for (const name of readdirSync(packRoot).filter((item) => item.endsWith(".zip"))) rmSync(path.join(packRoot, name));
if (pack) {
  cpSync(path.join(packInput, pack.archive), path.join(packRoot, pack.archive));
  // Each signed native bundle carries exactly its own target and digest.
  writeFileSync(path.join(packRoot, "manifest.json"), `${JSON.stringify({ schemaVersion: 1, packs: [pack] }, null, 2)}\n`);
  console.log(`Staged verified ${target} private runtime ${pack.version}`);
} else {
  writeFileSync(path.join(packRoot, "SOURCE-ONLY-TEST.txt"), "This explicit test build cannot prepare a clean computer.\n");
  console.log("Explicit source-only desktop test resources staged; clean-machine setup is unavailable in this test build.");
}
