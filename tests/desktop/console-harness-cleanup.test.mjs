import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { test } from "node:test";
import { terminateOwnedDriver } from "./console-harness-cleanup.mjs";

async function ownedChild(script, t) {
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  });
  await once(child, "message");
  return child;
}

test("cleanup waits for the owned child's delayed graceful exit", { skip: process.platform === "win32", timeout: 5000 }, async (t) => {
  const child = await ownedChild("process.on('SIGTERM', () => setTimeout(() => process.exit(0), 60)); process.send('ready'); setInterval(() => {}, 1000);", t);
  await terminateOwnedDriver(child, { graceMs: 1000, killMs: 1000 });
  assert.equal(child.exitCode, 0);
  assert.equal(child.signalCode, null);
  assert.throws(() => process.kill(child.pid, 0), { code: "ESRCH" });
});

test("cleanup escalates an actual child that ignores SIGTERM and waits for its exit", { skip: process.platform === "win32", timeout: 5000 }, async (t) => {
  const child = await ownedChild("process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000);", t);
  await terminateOwnedDriver(child, { graceMs: 40, killMs: 1000 });
  assert.equal(child.signalCode, "SIGKILL");
  assert.throws(() => process.kill(child.pid, 0), { code: "ESRCH" });
});

test("cleanup accepts an already exited owned child", { timeout: 5000 }, async () => {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  await once(child, "exit");
  await terminateOwnedDriver(child);
  assert.equal(child.exitCode, 0);
});

async function ownedWriter(t, fixtureRoot) {
  const writer = spawn(process.execPath, ["-e", `
    const fs = require('node:fs');
    const path = require('node:path');
    const root = process.env.ALPHAGSM_CONSOLE_FIXTURE_ROOT;
    process.on('SIGTERM', () => {});
    const writeInventory = () => {
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(path.join(root, 'background-inventory'), 'active');
    };
    writeInventory();
    setInterval(writeInventory, 1000);
    process.send('ready');
  `], { env: { ...process.env, ALPHAGSM_CONSOLE_FIXTURE_ROOT: fixtureRoot }, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  t.after(async () => {
    if (writer.exitCode == null && writer.signalCode == null) {
      const exited = once(writer, "exit");
      writer.kill("SIGKILL");
      await exited;
    }
  });
  await once(writer, "message");
  return writer;
}

test("cleanup settles an owned background writer after the driver has already exited", { skip: process.platform !== "linux", timeout: 5000 }, async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "alphagsm-desktop-console-cleanup-"));
  const fixtureRoot = path.join(root, "fake-alphagsm");
  mkdirSync(fixtureRoot);
  const writer = await ownedWriter(t, fixtureRoot);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const driver = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  await once(driver, "exit");
  await terminateOwnedDriver(driver, { fixtureRoot, graceMs: 40, killMs: 1000 });
  if (writer.exitCode == null && writer.signalCode == null) await once(writer, "exit");
  assert.notEqual(writer.signalCode, null, "The owned background inventory writer survived cleanup.");
  rmSync(root, { recursive: true });
  await pause(40);
  assert.equal(existsSync(root), false, "An owned process recreated the fixture after cleanup.");
});

test("cleanup preserves a live process with another fixture's exact ownership marker", { skip: process.platform !== "linux", timeout: 5000 }, async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "alphagsm-desktop-console-cleanup-"));
  const fixtureRoot = path.join(root, "fake-alphagsm");
  const otherRoot = path.join(root, "fake-alphagsm-other");
  mkdirSync(fixtureRoot);
  const writer = await ownedWriter(t, fixtureRoot);
  const other = await ownedWriter(t, otherRoot);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const driver = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  await once(driver, "exit");
  await terminateOwnedDriver(driver, { fixtureRoot, graceMs: 40, killMs: 1000 });
  if (writer.exitCode == null && writer.signalCode == null) await once(writer, "exit");
  assert.notEqual(writer.signalCode, null, "The owned process was not stopped.");
  assert.equal(other.signalCode, null, "Cleanup signalled another fixture's process.");
  assert.equal(other.exitCode, null);
  assert.doesNotThrow(() => process.kill(other.pid, 0));
  await pause(15);
  assert.equal(readFileSync(path.join(otherRoot, "background-inventory"), "utf8"), "active");
});
