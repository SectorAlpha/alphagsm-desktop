import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptFile = fileURLToPath(import.meta.url);
const defaultRepoRoot = path.resolve(path.dirname(scriptFile), "..");

export function stageDesktopResources(options = {}) {
  const repoRoot = options.repoRoot ?? defaultRepoRoot;
  const resourcesRoot = options.resourcesRoot ?? path.join(repoRoot, "src-tauri", "resources");
  const sourceOnly = options.sourceOnly ?? (process.argv.includes("--source-only") || process.env.ALPHAGSM_SOURCE_ONLY_TEST_BUILD === "1");
  const packInput = options.packInput ?? process.env.ALPHAGSM_RUNTIME_PACK_DIR;
  const target = `${{ darwin: "macos", win32: "windows", linux: "linux" }[process.platform]}-${{ x64: "x86_64", arm64: "aarch64" }[process.arch]}`;

  const legacySourceTest = options.legacySourceTest ?? process.argv.includes("--legacy-source-pack-test");
  if (!sourceOnly && !legacySourceTest) {
    const flag = process.argv.indexOf("--release-lock");
    const releaseLock = options.releaseLock ?? process.env.ALPHAGSM_RELEASE_LOCK ?? (flag >= 0 ? process.argv[flag + 1] : undefined);
    if (!releaseLock) throw new Error("Production staging requires an explicit published core release lock (--release-lock or ALPHAGSM_RELEASE_LOCK).");
    if (!packInput) throw new Error("Set ALPHAGSM_RUNTIME_PACK_DIR to the output of scripts/build-binary-runtime-pack.py.");
    const python = options.python ?? process.env.ALPHAGSM_BUILD_PYTHON ?? (process.platform === "win32" ? "python" : "python3");
    const staged = spawnSync(python, ["-I", "-B", path.join(path.dirname(scriptFile), "stage-binary-resources.py"),
      "--pack-input", packInput, "--release-lock", releaseLock, "--resources", resourcesRoot], { encoding: "utf8" });
    if (staged.error || staged.status !== 0) throw new Error(`Published core resource staging failed: ${staged.error?.message ?? staged.stderr}`);
    console.log(`Staged release-locked ${target} AlphaGSM executable`);
    return;
  }

  // Validate before touching staged files. A release never silently ships a
  // source-only catalog which cannot prepare a clean computer.
  let pack;
  let archive;
  if (!sourceOnly) {
    if (!packInput) {
      throw new Error("Set ALPHAGSM_RUNTIME_PACK_DIR to the output of scripts/build-runtime-pack.py. Source-only bridge tests may explicitly use --source-only.");
    }
    const manifest = JSON.parse(readFileSync(path.join(packInput, "manifest.json"), "utf8"));
    if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.packs)) throw new Error("Invalid runtime manifest");
    const matching = manifest.packs.filter((item) => item.target === target);
    if (matching.length !== 1) throw new Error(`Expected exactly one verified runtime pack for ${target}`);
    pack = matching[0];
    if (!pack.archive || path.basename(pack.archive) !== pack.archive || /[\\:]/.test(pack.archive)) throw new Error("Unsafe runtime archive path");
    archive = path.join(packInput, pack.archive);
    if (!existsSync(archive) || statSync(archive).size !== pack.archiveBytes) throw new Error("Missing or truncated runtime pack");
    const digest = createHash("sha256").update(readFileSync(archive)).digest("hex");
    if (digest !== pack.sha256) throw new Error("Runtime pack checksum mismatch");
  }

  mkdirSync(resourcesRoot, { recursive: true });
  const temporary = mkdtempSync(path.join(resourcesRoot, ".stage-runtime-"));
  try {
    const source = path.join(temporary, "AlphaGSM");
    const helpers = path.join(temporary, "scripts");
    const python = options.python ?? process.env.ALPHAGSM_BUILD_PYTHON ?? (process.platform === "win32" ? "python" : "python3");
    const argumentsForHelper = ["-I", "-B", path.join(path.dirname(scriptFile), "stage-runtime-source.py"),
      "--source-output", source, "--helper-output", helpers];
    if (pack) argumentsForHelper.push("--archive", archive, "--archive-bytes", String(pack.archiveBytes), "--sha256", pack.sha256);
    else argumentsForHelper.push("--source-only", "--repository", repoRoot);
    const staged = spawnSync(python, argumentsForHelper, {
      encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    if (staged.error || staged.status !== 0) {
      throw new Error(`Desktop resource staging requires build-only Python 3.12+ and verified source: ${staged.error?.message ?? staged.stderr}`);
    }

    // Extract and validate everything before replacing the source and helpers
    // included by Cargo or clearing a previously staged runtime manifest.
    const sourceRoot = path.join(resourcesRoot, "runtime", "AlphaGSM");
    const helperRoot = path.join(resourcesRoot, "scripts");
    mkdirSync(path.dirname(sourceRoot), { recursive: true });
    for (const [prepared, destination] of [[source, sourceRoot], [helpers, helperRoot]]) {
      rmSync(destination, { force: true, recursive: true });
      renameSync(prepared, destination);
    }
    const packRoot = path.join(resourcesRoot, "runtime-packs");
    mkdirSync(packRoot, { recursive: true });
    for (const name of ["manifest.json", "SOURCE-ONLY-TEST.txt", ...readdirSync(packRoot).filter((item) => item.endsWith(".zip"))]) {
      rmSync(path.join(packRoot, name), { force: true });
    }
    if (pack) {
      cpSync(archive, path.join(packRoot, pack.archive));
      writeFileSync(path.join(packRoot, "manifest.json"), `${JSON.stringify({ schemaVersion: 1, packs: [pack] }, null, 2)}\n`);
      console.log(`Staged verified ${target} private runtime ${pack.version}`);
    } else {
      writeFileSync(path.join(packRoot, "SOURCE-ONLY-TEST.txt"), "This explicit test build cannot prepare a clean computer.\n");
      console.log("Explicit source-only desktop test resources staged; clean-machine setup is unavailable in this test build.");
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

// Node resolves ESM filenames through symlinks by default, while argv retains
// the invoked path (including macOS /var aliases). Compare canonical paths so
// an actual CLI invocation cannot silently skip resource validation/staging.
if (process.argv[1] && existsSync(process.argv[1])
    && realpathSync(process.argv[1]) === realpathSync(scriptFile)) stageDesktopResources();
