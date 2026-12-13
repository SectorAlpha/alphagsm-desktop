import { beforeEach, describe, expect, it, vi } from "vitest";

import { fetchRemoteJson } from "./remoteApi";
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
