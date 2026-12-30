import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchRemoteJson, normalizeRemoteError, rememberControllerBaseUrl } from "./remoteApi";
import {
  clearRemoteAuthSession,
  getRemoteAuthSession,
  loginToAlphaPlatform,
  setRemoteAuthSession,
} from "./remoteAuth";

let tauriMode = false;

vi.mock("./runtime", () => ({
  isTauriRuntime: () => tauriMode,
}));

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: Record<string, unknown>) => invokeMock(command, args),
}));

const REMOTE_SESSION_EXPIRED_ERROR =
  "Remote controller session expired. Sign in through Sector Alpha again.";

describe("remoteApi", () => {
  beforeEach(async () => {
    tauriMode = false;
    invokeMock.mockReset();
    localStorage.clear();
    await clearRemoteAuthSession();
  });

  it("clears the desktop session when the controller proxy reports the session expired", async () => {
    await setRemoteAuthSession({
      access_token: "access-token",
      refresh_token: "refresh-token",
    });
    expect(getRemoteAuthSession()).not.toBeNull();

    tauriMode = true;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_http_request") {
        throw new Error(REMOTE_SESSION_EXPIRED_ERROR);
      }
      return null;
    });

    await expect(fetchRemoteJson("/api/v1/servers")).rejects.toThrow(REMOTE_SESSION_EXPIRED_ERROR);
    expect(getRemoteAuthSession()).toBeNull();
    expect(invokeMock).toHaveBeenCalledWith("remote_http_request", {
      method: "GET",
      path: "/api/v1/servers",
      body: null,
    });
  });

  it("keeps a sign-in that lands while the controller proxy reports the session expired", async () => {
    await setRemoteAuthSession({
      access_token: "access-token",
      refresh_token: "refresh-token",
    });
    tauriMode = true;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "login_sector_alpha") {
        return {
          authenticated: true,
          accountName: "operator",
          authBaseUrl: "https://auth.sector-alpha.net",
        };
      }
      if (command === "remote_http_request") {
        await loginToAlphaPlatform({ username: "operator", password: "secret" });
        throw new Error(REMOTE_SESSION_EXPIRED_ERROR);
      }
      return null;
    });

    await expect(fetchRemoteJson("/api/v1/servers")).rejects.toThrow(REMOTE_SESSION_EXPIRED_ERROR);
    expect(getRemoteAuthSession()?.accountName).toBe("operator");
    expect(invokeMock).not.toHaveBeenCalledWith("write_remote_auth_session", { session: null });
  });
});

const UNEXPECTED = "The controller returned an unexpected response";

describe("normalizeRemoteError", () => {
  it.each([
    ["network", "", "network", "Could not reach the controller. Check the connection and try again."],
    [401, '{"detail":"Not Authorized"}', "auth", "Not Authorized"],
    [401, "{}", "auth", "The controller did not accept this sign-in. Sign in through Sector Alpha again."],
    [403, '{"detail":"nope"}', "forbidden", "You don't have access to operate this server."],
    [403, "<html>Forbidden</html>", "forbidden", "You don't have access to operate this server."],
    [404, '{"detail":"missing server"}', "validation", "missing server"],
    [409, '{"detail":"name taken"}', "validation", "name taken"],
    [422, '{"detail":[{"msg":"Field required"},{"msg":"Value is too long"}]}', "validation",
      "Field required; Value is too long"],
    [400, "{}", "validation", "Remote API request failed with status 400."],
    [500, '{"detail":"Runtime unavailable"}', "server", "Runtime unavailable"],
    [502, "<!DOCTYPE html><h1>Bad gateway</h1>", "server", UNEXPECTED],
    [500, "Internal Server Error", "server", UNEXPECTED],
    [503, "", "server", UNEXPECTED],
    [500, '{"detail":"<html><body>trace</body></html>"}', "server", UNEXPECTED],
  ] as const)("maps %s %s", (status, body, kind, message) => {
    expect(normalizeRemoteError(status, body)).toEqual({ kind, message });
  });

  it("accepts an already parsed body", () => {
    expect(normalizeRemoteError(422, { detail: [{ msg: "Field required" }] }).message).toBe("Field required");
  });

  it("removes credentials and tokens from a controller detail", () => {
    const { message } = normalizeRemoteError(500, {
      detail: "GET https://admin:hunter2@node.example/x with Bearer abc.def-ghi failed",
    });
    expect(message).toBe("GET https://node.example/x with Bearer [hidden] failed");
  });
});

describe("browser controller requests", () => {
  const fetchMock = vi.fn();
  const EXPIRED = REMOTE_SESSION_EXPIRED_ERROR;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  function serve(refresh: () => Promise<Response>, controller: (token: string) => Response) {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/auth/refresh-token")) return refresh();
      return controller(new Headers(init?.headers).get("Authorization") ?? "");
    });
  }
  const expireOld = (token: string) => token === "Bearer old" ? json(401, { detail: "expired" }) : json(200, ["ok"]);
  const newPair = async () => json(200, { access_token: "new", refresh_token: "new-refresh" });

  beforeEach(async () => {
    tauriMode = false;
    localStorage.clear();
    await clearRemoteAuthSession();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("VITE_ALPHA_PLATFORM_BASE_URL", "https://auth.example");
    rememberControllerBaseUrl("https://controller.example");
    await setRemoteAuthSession({ access_token: "old", refresh_token: "old-refresh" });
  });

  afterEach(() => {
    rememberControllerBaseUrl("");
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([400, 401])("clears the session when the refresh is rejected with %s", async (status) => {
    serve(async () => json(status, { detail: "no" }), expireOld);
    await expect(fetchRemoteJson("/api/v1/servers")).rejects.toThrow(EXPIRED);
    expect(getRemoteAuthSession()).toBeNull();
  });

  it.each([
    ["a server error", async () => json(502, {})],
    ["a network error", async () => { throw new TypeError("Failed to fetch"); }],
  ])("keeps the session when the refresh hits %s", async (_name, refresh) => {
    serve(refresh, expireOld);
    await expect(fetchRemoteJson("/api/v1/servers")).rejects.toThrow(
      "Sector Alpha could not renew the session. Try again.",
    );
    expect(getRemoteAuthSession()?.refreshToken).toBe("old-refresh");
  });

  it("refreshes once for requests that expire together", async () => {
    let refreshes = 0;
    serve(async () => (refreshes += 1) === 1 ? newPair() : json(401, {}), expireOld);
    await expect(Promise.all([
      fetchRemoteJson("/api/v1/servers"),
      fetchRemoteJson("/api/v1/nodes"),
    ])).resolves.toEqual([["ok"], ["ok"]]);
    expect(refreshes).toBe(1);
  });

  function heldRefresh() {
    let answer!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => { answer = resolve; });
    const started = vi.fn(() => response);
    serve(started, expireOld);
    return { answer, started };
  }

  it("stays signed out when the user signs out during a refresh", async () => {
    const refresh = heldRefresh();
    const request = fetchRemoteJson("/api/v1/servers");
    await vi.waitFor(() => expect(refresh.started).toHaveBeenCalled());

    await clearRemoteAuthSession();
    refresh.answer(await newPair());

    await expect(request).rejects.toThrow(EXPIRED);
    expect(getRemoteAuthSession()).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it.each([
    ["succeeds", newPair],
    ["is rejected", async () => json(401, {})],
  ])("cancels the old account's GET and keeps the new account when refresh %s after a switch", async (_name, result) => {
    const refresh = heldRefresh();
    const request = fetchRemoteJson("/api/v1/servers");
    await vi.waitFor(() => expect(refresh.started).toHaveBeenCalled());

    await clearRemoteAuthSession();
    await setRemoteAuthSession({ access_token: "other", refresh_token: "other-refresh" });
    refresh.answer(await result());

    await expect(request).rejects.toThrow();
    expect(fetchMock.mock.calls.filter(([url]) => url === "https://controller.example/api/v1/servers")).toHaveLength(1);
    expect(getRemoteAuthSession()?.refreshToken).toBe("other-refresh");
    expect(localStorage.getItem("alphagsm.remote-auth-session")).toContain("other-refresh");
  });

  function heldResponse() {
    let answer!: (response: Response) => void;
    let arrive!: () => void;
    const requested = new Promise<void>((resolve) => { arrive = resolve; });
    const response = new Promise<Response>((resolve) => { answer = resolve; });
    return { answer, requested, reply: () => { arrive(); return response; } };
  }

  describe.each([
    {
      operation: "stop command",
      path: "/api/v1/servers/shared/commands",
      init: { method: "POST", body: JSON.stringify({ command: "stop" }) },
    },
    {
      operation: "shared server file write",
      path: "/api/v1/servers/shared/files/content",
      init: { method: "PUT", body: JSON.stringify({ path: "server.cfg", content: "hostname Account A" }) },
    },
  ])("account switching during a $operation", ({ path, init }) => {
    type SentMutation = { url: string; method: string; body: BodyInit | null | undefined; authorization: string | null };

    function recordMutation(url: string, request: RequestInit | undefined): SentMutation {
      return {
        url,
        method: request?.method ?? "GET",
        body: request?.body,
        authorization: new Headers(request?.headers).get("Authorization"),
      };
    }

    function expectOnlyOriginalMutation(sent: SentMutation[]) {
      // The path and body belong to account A, even when B can operate this shared server.
      expect(sent).toEqual([{
        url: `https://controller.example${path}`,
        method: init.method,
        body: init.body,
        authorization: "Bearer old",
      }]);
      expect(getRemoteAuthSession()?.refreshToken).toBe("other-refresh");
      expect(localStorage.getItem("alphagsm.remote-auth-session")).toContain("other-refresh");
    }

    it("never replays the original mutation after a new login precedes its 401", async () => {
      const initial = heldResponse();
      const sent: SentMutation[] = [];
      fetchMock.mockImplementation((url: string, request?: RequestInit) => {
        sent.push(recordMutation(url, request));
        // A replay with B's credentials would be accepted by the shared server.
        return sent.length === 1 ? initial.reply() : Promise.resolve(json(200, { accepted: true }));
      });
      const outcome = fetchRemoteJson(path, init).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await initial.requested;

      await clearRemoteAuthSession();
      await setRemoteAuthSession({ access_token: "other", refresh_token: "other-refresh" });
      initial.answer(json(401, { detail: "expired account A" }));

      const result = await outcome;
      expectOnlyOriginalMutation(sent);
      expect(result).toEqual({ error: expect.any(Error) });
    });

    it.each([200, 401])("never replays the original mutation when A's pending refresh returns %s after a new login", async (status) => {
      const refresh = heldResponse();
      const sent: SentMutation[] = [];
      fetchMock.mockImplementation((url: string, request?: RequestInit) => {
        if (url.endsWith("/auth/refresh-token")) return refresh.reply();
        sent.push(recordMutation(url, request));
        return Promise.resolve(sent.length === 1
          ? json(401, { detail: "expired account A" })
          : json(200, { accepted: true }));
      });
      const outcome = fetchRemoteJson(path, init).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await refresh.requested;

      await clearRemoteAuthSession();
      await setRemoteAuthSession({ access_token: "other", refresh_token: "other-refresh" });
      refresh.answer(status === 200
        ? json(200, { access_token: "new", refresh_token: "new-refresh" })
        : json(401, { detail: "rejected account A" }));

      const result = await outcome;
      expectOnlyOriginalMutation(sent);
      expect(result).toEqual({ error: expect.any(Error) });
    });
  });

  it("retries a delayed 401 with rotated tokens from the same login without another refresh", async () => {
    const delayed = heldResponse();
    let refreshes = 0;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.endsWith("/auth/refresh-token")) {
        refreshes += 1;
        return newPair();
      }
      const token = new Headers(init?.headers).get("Authorization");
      if (url.endsWith("/api/v1/nodes") && token === "Bearer old") return delayed.reply();
      return Promise.resolve(expireOld(token ?? ""));
    });
    const late = fetchRemoteJson("/api/v1/nodes");
    await delayed.requested;
    await expect(fetchRemoteJson("/api/v1/servers")).resolves.toEqual(["ok"]);
    delayed.answer(json(401, { detail: "expired" }));

    await expect(late).resolves.toEqual(["ok"]);
    expect(refreshes).toBe(1);
    expect(getRemoteAuthSession()?.refreshToken).toBe("new-refresh");
  });

  it("gives up on a silent auth host and keeps the session", async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!url.endsWith("/auth/refresh-token")) return json(401, {});
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError")));
      });
    });
    const request = expect(fetchRemoteJson("/api/v1/servers")).rejects.toThrow(
      "Sector Alpha could not renew the session. Try again.",
    );
    await vi.waitFor(() => expect(timeout).toHaveBeenCalledWith(30_000));
    deadline.abort();

    await request;
    expect(getRemoteAuthSession()?.refreshToken).toBe("old-refresh");
    timeout.mockRestore();
  });

  it("reports an unreachable controller without the browser error", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(fetchRemoteJson("/api/v1/servers")).rejects.toThrow("Could not reach the controller.");
  });

  it.each([200, 500])("does not echo an HTML page returned with %s", async (status) => {
    fetchMock.mockResolvedValue(new Response("<!DOCTYPE html><p>proxy</p>", { status }));
    await expect(fetchRemoteJson("/api/v1/servers")).rejects.toThrow(new Error(UNEXPECTED));
  });

  it("explains a forbidden operation", async () => {
    fetchMock.mockResolvedValue(json(403, { detail: "denied" }));
    await expect(fetchRemoteJson("/api/v1/servers")).rejects.toThrow("You don't have access to operate this server.");
    expect(getRemoteAuthSession()).not.toBeNull();
  });
});
