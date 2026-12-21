const verifiedSessions = new WeakSet();
const buildGuidance = "This native test requires alphagsm-desktop with its embedded frontend. Build with ALPHAGSM_RUNTIME_PACK_DIR set using npx tauri build --debug --no-bundle, or select an installed release with ALPHAGSM_DESKTOP_BINARY.";

function originCategory(href) {
  if (href === "about:blank") return "blank";
  if (typeof href !== "string") return "other";
  try {
    const url = new URL(href);
    // Check the original authority too: URL normalizes explicit :80/:443 away.
    const authority = href.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i)?.[1].toLowerCase();
    const embedded = (url.protocol === "tauri:" && authority === "localhost")
      || (["http:", "https:"].includes(url.protocol) && authority === "tauri.localhost");
    return embedded ? "embedded" : "other";
  } catch { return "other"; }
}

export function isVerifiedEmbeddedSession(session) {
  return verifiedSessions.has(session);
}

export async function assertEmbeddedDesktopSession(session) {
  verifiedSessions.delete(session);
  let readiness = { originCategory: "other", titleMatches: false, bridgeCallable: false };
  let ready = false;
  let rejectedOrigin = false;
  try {
    await session.waitUntil(async () => {
      const identity = await session.execute(() => ({
        href: window.location.href,
        title: document.title,
        bridge: typeof window.__TAURI_INTERNALS__?.invoke === "function",
        complete: document.readyState === "complete",
      }));
      readiness = { originCategory: originCategory(identity?.href),
        titleMatches: identity?.title === "alphagsm-desktop", bridgeCallable: identity?.bridge === true };
      if (readiness.originCategory === "other") {
        // Return from WebDriver's polling loop immediately; callback exceptions
        // may otherwise be retried until its deadline.
        rejectedOrigin = true;
        return true;
      }
      ready = readiness.originCategory === "embedded" && readiness.titleMatches
        && readiness.bridgeCallable && identity.complete === true;
      return ready;
    }, { timeout: 30000, interval: 100, timeoutMsg: "The embedded desktop identity did not finish loading." });
    if (rejectedOrigin || !ready) throw new Error(buildGuidance);
    verifiedSessions.add(session);
  } catch {
    // Never include the unverified page's URL, title, body or driver exception.
    const message = `${buildGuidance} Readiness: ${JSON.stringify(readiness)}`;
    const failure = new Error(message);
    try { await session.deleteSession(); }
    catch {
      throw new AggregateError([failure, new Error("The unverified desktop session could not be closed; stop its test driver before retrying.")], message);
    }
    throw failure;
  }
}
