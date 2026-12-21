import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { prepareLinuxDesktopApplication } from "./linux-package-fixture.mjs";

const ownedDirectories = [];
afterEach(() => {
  for (const directory of ownedDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function makePackage({ includeHelper = true } = {}) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "alphagsm-deb-test-"));
  ownedDirectories.push(directory);
  const release = path.join(directory, "target/release");
  const packageDirectory = path.join(release, "bundle/deb");
  const source = path.join(directory, "package-source");
  const helperDirectory = path.join(source, "usr/lib/alphagsm-desktop/resources/scripts");
  for (const subdirectory of [packageDirectory, path.join(source, "DEBIAN"), path.join(source, "usr/bin"), helperDirectory]) {
    mkdirSync(subdirectory, { recursive: true });
  }
  writeFileSync(path.join(source, "DEBIAN/control"), "Package: alphagsm-desktop\nVersion: 0.1.0\nArchitecture: all\nMaintainer: AlphaGSM test\nDescription: Owned desktop packaging fixture\n");
  writeFileSync(path.join(source, "usr/bin/alphagsm-desktop"), "packaged executable");
  if (includeHelper) writeFileSync(path.join(helperDirectory, "game_requirements_helper.py"), "# packaged helper\n");
  const archive = path.join(packageDirectory, "alphagsm-desktop_0.1.0_all.deb");
  const built = spawnSync("dpkg-deb", ["--build", "--root-owner-group", source, archive], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const application = path.join(release, "alphagsm-desktop");
  writeFileSync(application, "raw executable");
  return { directory, application };
}

describe("Linux installed-package GUI fixture", { skip: process.platform !== "linux" }, () => {
  it("launches the package executable with its own helper even when raw release assets are missing", () => {
    const { directory, application } = makePackage();
    const prepared = prepareLinuxDesktopApplication(application, directory);
    assert.notEqual(prepared.application, application);
    assert.equal(readFileSync(prepared.application, "utf8"), "packaged executable");
    assert.equal(readFileSync(prepared.requirementsHelper, "utf8"), "# packaged helper\n");
    assert.equal(existsSync(path.join(path.dirname(application), "resources")), false);
  });

  it("rejects a package missing the game reader even when the raw build has a copy", () => {
    const { directory, application } = makePackage({ includeHelper: false });
    const rawHelpers = path.join(path.dirname(application), "resources/scripts");
    mkdirSync(rawHelpers, { recursive: true });
    writeFileSync(path.join(rawHelpers, "game_requirements_helper.py"), "# must not hide a packaging error\n");
    assert.throws(() => prepareLinuxDesktopApplication(application, directory), /package is missing its game setup reader/i);
  });

  it("preserves a debug executable for source-only bridge development", () => {
    const application = "/temporary-workspace/target/debug/alphagsm-desktop";
    assert.deepEqual(prepareLinuxDesktopApplication(application, "/unused"), { application, requirementsHelper: null });
  });

  it("can validate an explicitly selected debug Debian package", () => {
    const { directory, application } = makePackage();
    const archive = path.join(path.dirname(application), "bundle/deb/alphagsm-desktop_0.1.0_all.deb");
    const debugApplication = path.join(directory, "target/debug/alphagsm-desktop");
    const prepared = prepareLinuxDesktopApplication(debugApplication, directory, archive);
    assert.notEqual(prepared.application, debugApplication);
    assert.equal(readFileSync(prepared.application, "utf8"), "packaged executable");
    assert.equal(readFileSync(prepared.requirementsHelper, "utf8"), "# packaged helper\n");
  });
});
