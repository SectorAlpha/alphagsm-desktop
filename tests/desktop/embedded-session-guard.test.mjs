import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";
import { assertEmbeddedDesktopSession, isVerifiedEmbeddedSession } from "./embedded-session-guard.mjs";

function session({ href = "tauri://localhost/", title = "AlphaGSM Ops", bridge = true, closeFails = false, inspectFails = false } = {}) {
  const calls = [];
  const forbidden = () => { throw new Error("Guard must not invoke commands or read page content"); };
  const context = {
    document: { readyState: "complete", title, get body() { return forbidden(); } },
    window: { location: { href }, __TAURI_INTERNALS__: bridge ? { invoke: bridge === true ? forbidden : 42 } : undefined },
    localStorage: { clear: forbidden },
  };
  return {
    calls,
    async execute(callback) {
      calls.push("inspect");
      if (inspectFails) throw new Error("private-inspection-marker");
      return runInNewContext(`(${callback.toString()})()`, context);
    },
    async waitUntil(check) { assert.equal(await check(), true); },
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
    });
  }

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
