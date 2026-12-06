const verifiedSessions = new WeakSet();
const buildGuidance = "This native test requires AlphaGSM Ops with its embedded frontend. Build with ALPHAGSM_RUNTIME_PACK_DIR set using npx tauri build --debug --no-bundle, or select an installed release with ALPHAGSM_DESKTOP_BINARY.";

function hasEmbeddedIdentity(identity) {
  if (identity?.title !== "AlphaGSM Ops" || identity?.bridge !== true || typeof identity.href !== "string") return false;
  try {
    const url = new URL(identity.href);
    // Check the original authority too: URL normalizes explicit :80/:443 away.
    const authority = identity.href.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i)?.[1].toLowerCase();
    return (url.protocol === "tauri:" && authority === "localhost")
      || (["http:", "https:"].includes(url.protocol) && authority === "tauri.localhost");
  } catch { return false; }
}

export function isVerifiedEmbeddedSession(session) {
  return verifiedSessions.has(session);
}

export async function assertEmbeddedDesktopSession(session) {
  verifiedSessions.delete(session);
  try {
    await session.waitUntil(() => session.execute(() => document.readyState === "complete"),
      { timeout: 30000, timeoutMsg: "The desktop page did not finish loading." });
    const identity = await session.execute(() => ({
      href: window.location.href,
      title: document.title,
      bridge: typeof window.__TAURI_INTERNALS__?.invoke === "function",
    }));
    if (!hasEmbeddedIdentity(identity)) throw new Error(buildGuidance);
    verifiedSessions.add(session);
  } catch {
    // Never include the unverified page's URL, title, body or driver exception.
    const failure = new Error(buildGuidance);
    try { await session.deleteSession(); }
    catch {
      throw new AggregateError([failure, new Error("The unverified desktop session could not be closed; stop its test driver before retrying.")], buildGuidance);
    }
    throw failure;
  }
}
