import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

// Tauri's bundler mutates the raw release binary for each package target. Test
// the executable and resources that will actually be installed together.
export function prepareLinuxDesktopApplication(application, ownedDirectory, packageArchive) {
  const releaseDirectory = path.dirname(application);
  if (!packageArchive) {
    if (path.basename(releaseDirectory) !== "release") return { application, requirementsHelper: null };
    const packages = path.join(releaseDirectory, "bundle/deb");
    assert(existsSync(packages), "Build the Linux Debian package before running the release GUI harness.");
    const archives = readdirSync(packages).filter((name) => name.endsWith(".deb"));
    assert.equal(archives.length, 1, "The release GUI harness needs exactly one Debian package.");
    packageArchive = path.join(packages, archives[0]);
  }
  const extracted = path.join(ownedDirectory, "installed-package");
  const unpack = spawnSync("dpkg-deb", ["--extract", packageArchive, extracted], {
    encoding: "utf8", timeout: 60000,
  });
  assert.equal(unpack.status, 0, `Could not extract the Linux desktop package: ${unpack.error?.message ?? unpack.stderr}`);
  const name = path.basename(application);
  const installedApplication = path.join(extracted, "usr/bin", name);
  assert(existsSync(installedApplication), "The Linux package is missing its desktop executable.");
  const libraries = path.join(extracted, "usr/lib");
  const helpers = existsSync(libraries) ? readdirSync(libraries, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(libraries, entry.name, "resources/scripts/game_requirements_helper.py"))
    .filter((helper) => existsSync(helper)) : [];
  assert(helpers.length > 0, "The Linux package is missing its game setup reader.");
  assert.equal(helpers.length, 1, "The Linux package has ambiguous game setup readers.");
  return { application: installedApplication, requirementsHelper: helpers[0] };
}
