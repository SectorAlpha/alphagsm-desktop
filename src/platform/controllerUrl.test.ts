import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getRemoteApiBaseUrl,
  hydrateControllerBaseUrl,
  rememberControllerBaseUrl,
} from "./remoteApi";

const tauriState = vi.hoisted(() => ({ enabled: true }));
const invokeMock = vi.hoisted(() => vi.fn());

vi.mock("./runtime", () => ({
  isTauriRuntime: () => tauriState.enabled,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: Record<string, unknown>) => invokeMock(command, args),
}));

afterEach(() => {
  rememberControllerBaseUrl("");
  invokeMock.mockReset();
});

describe("controller URL cache", () => {
  it("discards a controller URL read that started before a save", async () => {
    let release: (value: string) => void = () => {};
    invokeMock.mockImplementation((command: string) => {
      if (command === "read_controller_base_url") {
        return new Promise<string>((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve("");
    });

    const pending = hydrateControllerBaseUrl();
    rememberControllerBaseUrl("https://controller.example");
    release("https://old.example");
    await pending;

    expect(getRemoteApiBaseUrl()).toBe("https://controller.example");
  });
});
