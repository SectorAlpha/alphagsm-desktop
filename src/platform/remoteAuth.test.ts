import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearRemoteAuthSession,
  getRemoteAuthSession,
  hasRemoteAuthSession,
  hydrateRemoteAuthSession,
  isAlphaPlatformAuthConfigured,
  loginToAlphaPlatform,
  logoutRemoteAuthSession,
  refreshRemoteAuthSession,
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

const originalFetch = globalThis.fetch;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

describe("remoteAuth", () => {
  beforeEach(async () => {
    tauriMode = false;
    invokeMock.mockReset();
    localStorage.clear();
    vi.unstubAllEnvs();
    await clearRemoteAuthSession();
  });

  afterEach(async () => {
    tauriMode = false;
    localStorage.clear();
    await clearRemoteAuthSession();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    globalThis.fetch = originalFetch;
  });

  it("stores and reads a runtime remote session", async () => {
    expect(hasRemoteAuthSession()).toBe(false);

    const session = await setRemoteAuthSession({
      access_token: "access-token",
      refresh_token: "refresh-token",
    });

    expect(session).toEqual({
      accessToken: "access-token",
      refreshToken: "refresh-token",
      accountName: null,
      source: "runtime",
    });
    expect(getRemoteAuthSession()).toEqual(session);
    expect(hasRemoteAuthSession()).toBe(true);

    await clearRemoteAuthSession();
    expect(getRemoteAuthSession()).toBeNull();
    expect(hasRemoteAuthSession()).toBe(false);
  });

  it("logs in through alpha-platform and persists the returned token pair", async () => {
    vi.stubEnv("VITE_ALPHA_PLATFORM_BASE_URL", "https://alpha.example");

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ message: "Login form rendered", csrf_token: "csrf-123" }))
      .mockResolvedValueOnce(jsonResponse({ access_token: "access-1", refresh_token: "refresh-1" }));

    globalThis.fetch = fetchMock;

    const session = await loginToAlphaPlatform({
      username: "operator",
      password: "secret",
    });

    expect(session).toEqual({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      accountName: "operator",
      source: "runtime",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://alpha.example/auth/login");
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://alpha.example/auth/login");
    expect(getRemoteAuthSession()).toEqual(session);
  });

  it("refreshes an existing runtime remote session", async () => {
    vi.stubEnv("VITE_ALPHA_PLATFORM_BASE_URL", "https://alpha.example");
    await setRemoteAuthSession({
      access_token: "access-old",
      refresh_token: "refresh-old",
    });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ access_token: "access-new", refresh_token: "refresh-new" }));

    globalThis.fetch = fetchMock;

    const session = await refreshRemoteAuthSession();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://alpha.example/auth/refresh-token");
    expect(session).toEqual({
      accessToken: "access-new",
      refreshToken: "refresh-new",
      accountName: null,
      source: "runtime",
    });
    expect(getRemoteAuthSession()).toEqual(session);
  });

  it("clears the local session when logging out", async () => {
    vi.stubEnv("VITE_ALPHA_PLATFORM_BASE_URL", "https://alpha.example");
    await setRemoteAuthSession({
      access_token: "access-token",
      refresh_token: "refresh-token",
    });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ message: "Logged out" }));

    globalThis.fetch = fetchMock;

    await logoutRemoteAuthSession();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://alpha.example/auth/logout");
    const logoutHeaders = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(logoutHeaders.get("Authorization")).toBe("access-token");
    expect(logoutHeaders.get("X-REFRESHToken")).toBe("refresh-token");
    expect(getRemoteAuthSession()).toBeNull();
    expect(hasRemoteAuthSession()).toBe(false);
  });

  it("keeps Sector Alpha tokens out of localStorage when the desktop keyring accepts them", async () => {
    tauriMode = true;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "login_sector_alpha") {
        return {
          authenticated: true,
          accountName: "operator",
          authBaseUrl: "https://auth.sector-alpha.net",
        };
      }
      throw new Error(command);
    });

    const session = await loginToAlphaPlatform({ username: "operator", password: "secret" });

    expect(session.accountName).toBe("operator");
    expect(session.accessToken).toBe("");
    expect(session.refreshToken).toBe("");
    expect(localStorage.getItem("alphagsm.remote-auth-session")).toBeNull();
    expect(invokeMock).toHaveBeenCalledWith("login_sector_alpha", {
      username: "operator",
      password: "secret",
      authBaseUrl: null,
    });
    expect(hasRemoteAuthSession()).toBe(true);
    expect(getRemoteAuthSession()).toEqual(session);
  });

  it("leaves the desktop cache empty when Sector Alpha sign-in fails", async () => {
    tauriMode = true;
    invokeMock.mockRejectedValue(new Error("Password is required."));

    await expect(loginToAlphaPlatform({ username: "operator", password: "" })).rejects.toThrow(
      "Password is required.",
    );
    expect(getRemoteAuthSession()).toBeNull();
    expect(hasRemoteAuthSession()).toBe(false);
    expect(localStorage.getItem("alphagsm.remote-auth-session")).toBeNull();
  });

  it("hydrates a desktop session from keyring status without fetching the auth host", async () => {
    tauriMode = true;
    globalThis.fetch = vi.fn(() => {
      throw new Error("desktop auth must not fetch");
    });
    invokeMock.mockResolvedValue({
      authenticated: true,
      accountName: "operator",
      authBaseUrl: "https://auth.sector-alpha.net",
    });

    await expect(hydrateRemoteAuthSession()).resolves.toEqual({
      accessToken: "",
      refreshToken: "",
      accountName: "operator",
      source: "runtime",
    });
    expect(invokeMock).toHaveBeenCalledWith("read_sector_alpha_status", undefined);
    expect(hasRemoteAuthSession()).toBe(true);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("treats an unauthenticated desktop status as signed out", async () => {
    tauriMode = true;
    invokeMock.mockResolvedValue({
      authenticated: false,
      accountName: null,
      authBaseUrl: "https://auth.sector-alpha.net",
    });

    await expect(hydrateRemoteAuthSession()).resolves.toBeNull();
    expect(hasRemoteAuthSession()).toBe(false);
  });

  it("returns the cached desktop session without a frontend refresh call", async () => {
    tauriMode = true;
    globalThis.fetch = vi.fn(() => {
      throw new Error("desktop auth must not fetch");
    });
    invokeMock.mockResolvedValue({
      authenticated: true,
      accountName: "operator",
      authBaseUrl: "https://auth.sector-alpha.net",
    });
    const session = await loginToAlphaPlatform({ username: "operator", password: "secret" });
    invokeMock.mockClear();

    await expect(refreshRemoteAuthSession()).resolves.toEqual(session);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("signs the desktop session out through the keyring command", async () => {
    tauriMode = true;
    const fetchMock = vi.fn(() => {
      throw new Error("desktop auth must not fetch");
    });
    globalThis.fetch = fetchMock;
    invokeMock.mockResolvedValue({
      authenticated: true,
      accountName: "operator",
      authBaseUrl: "https://auth.sector-alpha.net",
    });
    await loginToAlphaPlatform({ username: "operator", password: "secret" });
    invokeMock.mockClear();

    await logoutRemoteAuthSession();

    expect(invokeMock).toHaveBeenCalledWith("logout_sector_alpha", { authBaseUrl: null });
    expect(getRemoteAuthSession()).toBeNull();
    expect(hasRemoteAuthSession()).toBe(false);
    expect(localStorage.getItem("alphagsm.remote-auth-session")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats desktop Sector Alpha sign-in as configured without a Vite auth URL", () => {
    tauriMode = true;
    vi.stubEnv("VITE_ALPHA_PLATFORM_BASE_URL", "");

    expect(isAlphaPlatformAuthConfigured()).toBe(true);
  });

  it("stays unconfigured in the browser when the auth URL is empty", () => {
    tauriMode = false;
    vi.stubEnv("VITE_ALPHA_PLATFORM_BASE_URL", "");

    expect(isAlphaPlatformAuthConfigured()).toBe(false);
  });

  it("keeps the desktop session when keyring logout fails", async () => {
    tauriMode = true;
    localStorage.setItem(
      "alphagsm.remote-auth-session",
      JSON.stringify({ accessToken: "stale", refreshToken: "stale" }),
    );
    invokeMock.mockResolvedValue({
      authenticated: true,
      accountName: "operator",
      authBaseUrl: "https://auth.sector-alpha.net",
    });
    const session = await loginToAlphaPlatform({ username: "operator", password: "secret" });
    invokeMock.mockReset();
    invokeMock.mockRejectedValue(new Error("keyring locked"));

    await expect(logoutRemoteAuthSession()).rejects.toThrow("keyring locked");
    expect(getRemoteAuthSession()).toEqual(session);
    expect(hasRemoteAuthSession()).toBe(true);
    expect(localStorage.getItem("alphagsm.remote-auth-session")).toBe(
      JSON.stringify({ accessToken: "stale", refreshToken: "stale" }),
    );
    expect(invokeMock).toHaveBeenCalledWith("logout_sector_alpha", { authBaseUrl: null });
  });

  it("does not let a status read that started first overwrite a login", async () => {
    tauriMode = true;
    let releaseStatus: (value: unknown) => void = () => {};
    invokeMock.mockImplementation((command: string) => {
      if (command === "read_sector_alpha_status") {
        return new Promise((resolve) => {
          releaseStatus = resolve;
        });
      }
      if (command === "login_sector_alpha") {
        return Promise.resolve({
          authenticated: true,
          accountName: "operator",
          authBaseUrl: "https://auth.sector-alpha.net",
        });
      }
      return Promise.resolve(null);
    });

    const pending = hydrateRemoteAuthSession();
    const session = await loginToAlphaPlatform({
      username: "operator",
      password: "secret",
    });
    releaseStatus({
      authenticated: false,
      accountName: null,
      authBaseUrl: "https://auth.sector-alpha.net",
    });
    await pending;

    expect(session.accountName).toBe("operator");
    expect(getRemoteAuthSession()?.accountName).toBe("operator");
  });
});
