import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";
import { assertEmbeddedDesktopSession, isVerifiedEmbeddedSession } from "./embedded-session-guard.mjs";

function session({ href = "tauri://localhost/", title = "alphagsm-desktop", bridge = true, closeFails = false, inspectFails = false, frames } = {}) {
  const calls = [];
  const timing = { elapsedMs: 0, timeout: null };
  let inspected = 0;
  const forbidden = () => { throw new Error("Guard must not invoke commands or read page content"); };
  return {
    calls,
    timing,
    async execute(callback) {
      calls.push("inspect");
      if (inspectFails) throw new Error("private-inspection-marker");
      const current = { href, title, bridge, readyState: "complete", ...frames?.[Math.min(inspected++, frames.length - 1)] };
      const context = {
        document: { readyState: current.readyState, title: current.title, get body() { return forbidden(); } },
        window: { location: { href: current.href }, __TAURI_INTERNALS__: current.bridge ? { invoke: current.bridge === true ? forbidden : 42 } : undefined },
        localStorage: { clear: forbidden },
      };
      return runInNewContext(`(${callback.toString()})()`, context);
    },
    async waitUntil(check, { timeout, interval = 100 }) {
      timing.timeout = timeout;
      for (let elapsed = 0; elapsed < timeout; elapsed += interval) {
        timing.elapsedMs = elapsed;
        if (await check()) return;
      }
      timing.elapsedMs = timeout;
      throw new Error("private-readiness-timeout-marker");
    },
    async deleteSession() {
      calls.push("close");
      if (closeFails) throw new Error("private-cleanup-marker");
    },
  };
}

describe("embedded desktop session guard", () => {
  for (const href of ["tauri://localhost/", "tauri://localhost/servers?game=terraria#world",
    "http://tauri.localhost/", "https://tauri.localhost/servers"]) {
    it(`accepts the standard embedded origin ${href}`, async () => {
      const browser = session({ href });
      await assertEmbeddedDesktopSession(browser);
      assert.equal(isVerifiedEmbeddedSession(browser), true);
      assert.equal(browser.calls.includes("close"), false);
    });
  }

  for (const href of ["http://localhost:5173/", "http://127.0.0.1:5174/", "https://example.test/",
    "http://tauri.localhost:5173/", "http://tauri.localhost:80/", "tauri://localhost:443/",
    "tauri://other/", "https://tauri.localhost.example.test/", "https://user@tauri.localhost/", "invalid"]) {
    it(`closes an untrusted session at ${href} before further actions`, async () => {
      const browser = session({ href });
      await assert.rejects(assertEmbeddedDesktopSession(browser), /npx tauri build --debug --no-bundle/);
      assert.equal(isVerifiedEmbeddedSession(browser), false);
      assert.equal(browser.calls.at(-1), "close");
      assert.equal(browser.calls.filter((call) => call === "close").length, 1);
      assert.equal(browser.timing.elapsedMs, 0);
    });
  }

  it("waits through the initial completed about:blank document until embedded identity is ready", async () => {
    const blank = { href: "about:blank", title: "", bridge: false };
    const browser = session({ frames: [blank, blank, {}] });
    await assertEmbeddedDesktopSession(browser);
    assert.equal(isVerifiedEmbeddedSession(browser), true);
    assert.equal(browser.calls.includes("close"), false);
    assert(browser.timing.elapsedMs > 0);
    assert.equal(browser.timing.timeout, 30000);
  });

  it("waits for the title, bridge and completed document on a trusted embedded origin", async () => {
    const browser = session({ href: "http://tauri.localhost/", frames: [
      { title: "", bridge: false }, { bridge: false }, { readyState: "loading" }, {},
    ] });
    await assertEmbeddedDesktopSession(browser);
    assert.equal(isVerifiedEmbeddedSession(browser), true);
    assert.equal(browser.calls.includes("close"), false);
    assert.equal(browser.timing.elapsedMs, 300);
  });

  it("closes persistent about:blank only at the bounded deadline with safe diagnostics", async () => {
    const browser = session({ href: "about:blank", title: "", bridge: false });
    await assert.rejects(assertEmbeddedDesktopSession(browser), (error) => {
      assert.match(error.message, /"originCategory":"blank"/);
      assert.match(error.message, /"titleMatches":false/);
      assert.match(error.message, /"bridgeCallable":false/);
      assert(!error.message.includes("about:blank"));
      assert(!error.message.includes("private-readiness-timeout-marker"));
      return true;
    });
    assert.equal(browser.timing.elapsedMs, 30000);
    assert.equal(isVerifiedEmbeddedSession(browser), false);
    assert.equal(browser.calls.at(-1), "close");
  });

  it("rejects an untrusted origin immediately even if a later document would be trusted", async () => {
    const browser = session({ frames: [{ href: "http://localhost:5173/" }, {}] });
    await assert.rejects(assertEmbeddedDesktopSession(browser));
    assert.equal(browser.timing.elapsedMs, 0);
    assert.equal(browser.calls.filter((call) => call === "inspect").length, 1);
    assert.equal(browser.calls.at(-1), "close");
  });

  it("requires both the AlphaGSM title and a callable native bridge", async () => {
    for (const options of [{ title: "Another application" }, { bridge: false }, { bridge: "not-callable" }]) {
      const browser = session(options);
      await assert.rejects(assertEmbeddedDesktopSession(browser), /embedded frontend/);
      assert.equal(isVerifiedEmbeddedSession(browser), false);
      assert.equal(browser.calls.at(-1), "close");
    }
  });

  it("closes the session when inspection itself fails without exposing its error", async () => {
    const browser = session({ inspectFails: true });
    await assert.rejects(assertEmbeddedDesktopSession(browser), (error) => {
      assert(!String(error).includes("private-inspection-marker"));
      return true;
    });
    assert.equal(browser.calls.at(-1), "close");
    assert.equal(isVerifiedEmbeddedSession(browser), false);
  });

  it("reports guard and cleanup failure without treating the session as verified", async () => {
    const browser = session({ title: "Other", closeFails: true });
    await assert.rejects(assertEmbeddedDesktopSession(browser), (error) => {
      assert(error instanceof AggregateError);
      assert.equal(error.errors.length, 2);
      assert.match(error.errors[0].message, /embedded frontend/);
      assert.match(error.errors[1].message, /could not be closed/);
      assert(!error.errors.some((failure) => failure.message.includes("private-cleanup-marker")));
      return true;
    });
    assert.equal(isVerifiedEmbeddedSession(browser), false);
    assert.equal(browser.calls.at(-1), "close");
  });

  it("revokes verification when the same session later has an untrusted origin", async () => {
    const browser = session();
    await assertEmbeddedDesktopSession(browser);
    const redirected = session({ href: "http://localhost:5173/" });
    browser.execute = redirected.execute.bind(redirected);
    await assert.rejects(assertEmbeddedDesktopSession(browser));
    assert.equal(isVerifiedEmbeddedSession(browser), false);
  });
});
