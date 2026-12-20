import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { persistDeviceState, queueDeviceState } from "../setup/deviceState";
import { persistPreference } from "./preferenceStorage";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => true }));
const preferenceKey = "alphagsm.desktopPreferences";
const updatedPreference = '{"automaticUpdates":false}';
function deferred() {
  let resolve!: () => void;
  let reject!: (failure: Error) => void;
  const promise = new Promise<void>((success, failure) => { resolve = success; reject = failure; });
  return { promise, resolve, reject };
}
function snapshot(index: number) {
  return (vi.mocked(invoke).mock.calls[index][1] as { values: Record<string, string> }).values;
}
beforeEach(() => { vi.mocked(invoke).mockReset(); localStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });
describe("preferences and job checkpoints share one durable writer", () => {
  it("does not leak a failed preference through a concurrent background job save", async () => {
    const first = deferred();
    vi.mocked(invoke).mockImplementationOnce(() => first.promise).mockResolvedValue(undefined);
    const preference = persistPreference(preferenceKey, updatedPreference, true);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    localStorage.setItem("alphagsm.jobHistory", '[{"id":"new-job"}]');
    queueDeviceState();
    first.reject(new Error("Native save failed"));
    await expect(preference).rejects.toThrow("Native save failed");
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    expect(localStorage.getItem(preferenceKey)).toBeNull();
    expect(snapshot(1)).toEqual({ "alphagsm.jobHistory": '[{"id":"new-job"}]' });
  });
  it("keeps an earlier queued background save isolated from a later unconfirmed preference", async () => {
    const first = deferred(); const second = deferred(); const third = deferred();
    vi.mocked(invoke).mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise).mockImplementationOnce(() => third.promise);
    localStorage.setItem("alphagsm.jobHistory", '[{"id":"initial"}]');
    const blocker = persistDeviceState();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    localStorage.setItem("alphagsm.jobHistory", '[{"id":"later"}]');
    const background = persistDeviceState();
    const preference = persistPreference(preferenceKey, updatedPreference, true);
    first.resolve(); await blocker;
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    const whileBackgroundPending = localStorage.getItem(preferenceKey);
    const backgroundSnapshot = snapshot(1);
    second.resolve(); await background;
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
    const whilePreferencePending = localStorage.getItem(preferenceKey);
    third.resolve(); await preference;
    expect(whileBackgroundPending).toBeNull();
    expect(whilePreferencePending).toBeNull();
    expect(backgroundSnapshot).toEqual({ "alphagsm.jobHistory": '[{"id":"later"}]' });
    expect(snapshot(2)[preferenceKey]).toBe(updatedPreference);
    expect(localStorage.getItem(preferenceKey)).toBe(updatedPreference);
  });
  it("includes a successful preference in a later queued background snapshot", async () => {
    const first = deferred();
    vi.mocked(invoke).mockImplementationOnce(() => first.promise).mockResolvedValue(undefined);
    const preference = persistPreference(preferenceKey, updatedPreference, true);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    localStorage.setItem("alphagsm.jobHistory", '[{"id":"completed"}]');
    localStorage.setItem("auth-token", "excluded");
    const background = persistDeviceState();
    first.resolve(); await preference; await background;
    expect(snapshot(1)).toEqual({ [preferenceKey]: updatedPreference, "alphagsm.jobHistory": '[{"id":"completed"}]' });
  });
  it("compensates native state if committing the confirmed preference locally fails", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === preferenceKey) throw new Error("Local storage unavailable");
      original.call(this, key, value);
    });
    await expect(persistPreference(preferenceKey, updatedPreference, true)).rejects.toThrow("Local storage unavailable");
    expect(snapshot(0)[preferenceKey]).toBe(updatedPreference);
    expect(snapshot(1)).toEqual({});
    expect(localStorage.getItem(preferenceKey)).toBeNull();
  });
});
