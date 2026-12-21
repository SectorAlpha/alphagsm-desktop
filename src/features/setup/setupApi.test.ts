import { beforeEach, expect, it, vi } from "vitest";
import { setupLocalServerStreaming } from "./setupApi";
const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => true }));
beforeEach(() => native.invoke.mockReset());
it("preserves a registered server's folder unless an explicit setup override is requested", async () => {
  await setupLocalServerStreaming("job-retry", "friday");
  expect(native.invoke).toHaveBeenLastCalledWith("setup_local_server_streaming", { jobId: "job-retry", serverId: "friday" });
  await setupLocalServerStreaming("job-explicit", "friday", undefined, undefined, undefined, "/srv/friday");
  expect(native.invoke).toHaveBeenLastCalledWith("setup_local_server_streaming", { jobId: "job-explicit", serverId: "friday", installDirectory: "/srv/friday" });
});
