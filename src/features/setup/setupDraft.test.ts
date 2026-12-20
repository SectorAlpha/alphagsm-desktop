import { beforeEach, describe, expect, it } from "vitest";
import { allocateInstanceId, readSetupDraft, resolveHostModule, saveSetupDraft } from "./setupDraft";

beforeEach(() => localStorage.clear());
describe("durable setup choices", () => {
  it("persists the intended folder with a new-create recovery identity", () => {
    saveSetupDraft({ destination: "ssh:west", moduleId: "tf2", desiredName: "Friday", instanceId: "friday", step: "download", operationId: "failed-create", installDirectory: "/original/friday" });
    expect(readSetupDraft("ssh:west")?.installDirectory).toBe("/original/friday");
  });
  it("retains a friendly name and immutable target ID across reloads without persisting extra values", () => {
    saveSetupDraft({ destination: "local", moduleId: "tf2", desiredName: "Friday night", instanceId: "friday-night", step: "prepare", secret: "never-save" } as never);
    expect(readSetupDraft("local", "tf2")).toEqual({ version: 1, destination: "local", moduleId: "tf2", desiredName: "Friday night", instanceId: "friday-night", step: "prepare" });
    expect(localStorage.getItem("alphagsm.guidedSetupDrafts")).not.toContain("never-save");
  });
  it("keeps equal names on different computers separate", () => {
    saveSetupDraft({ destination: "local", moduleId: "tf2", desiredName: "Friday night", instanceId: "friday-night", step: "download" });
    saveSetupDraft({ destination: "ssh:west", moduleId: "tf2", desiredName: "Friday night", instanceId: "friday-night-2", step: "download" });
    expect(readSetupDraft("local")?.instanceId).toBe("friday-night");
    expect(readSetupDraft("ssh:west")?.instanceId).toBe("friday-night-2");
  });
  it("allocates an available technical ID from a friendly name", () => {
    expect(allocateInstanceId("Friday night", ["friday-night", "friday-night-2"])).toBe("friday-night-3");
  });
  it("generates IDs accepted by the CLI for reserved, numeric and long friendly names", () => {
    expect(allocateInstanceId("Start")).toBe("game-start");
    expect(allocateInstanceId("123")).toBe("game-123");
    expect(allocateInstanceId("Minecraft.vanilla")).toBe("minecraft-vanilla");
    expect(allocateInstanceId("x".repeat(100))).toHaveLength(64);
    expect(allocateInstanceId("_Friday")).toBe("game-_friday");
  });
  it("keeps friendly names usable when Windows reserves their technical filename", () => {
    for (const name of ["Con", "PRN", "aux", "NUL", "COM1", "COM9", "LPT1", "LPT9"]) {
      expect(allocateInstanceId(name)).toBe(`game-${name.toLowerCase()}`);
    }
    expect(allocateInstanceId("Con", ["game-con"])).toBe("game-con-2");
    expect(allocateInstanceId("Conan")).toBe("conan");
    expect(allocateInstanceId("COM10")).toBe("com10");
    const draft = saveSetupDraft({ destination: "local", moduleId: "tf2", desiredName: "Con",
      instanceId: allocateInstanceId("Con"), step: "choose" });
    expect(draft.desiredName).toBe("Con");
    expect(readSetupDraft("local")?.desiredName).toBe("Con");
  });
  it("rejects unsupported versions and malformed persisted target identities", () => {
    localStorage.setItem("alphagsm.guidedSetupDrafts", JSON.stringify({ version: 99, drafts: {} }));
    expect(readSetupDraft()).toBeNull();
  });
});
describe("machine catalog resolution", () => {
  const modules = [
    { id: "machine.tf2", aliases: ["tf2"], supported: true },
    { id: "other", aliases: ["tf2"], supported: true },
  ];
  it("prefers exact module IDs and accepts only a unique host-reported alias", () => {
    expect(resolveHostModule(modules, "machine.tf2")?.id).toBe("machine.tf2");
    expect(resolveHostModule(modules.slice(0, 1), "tf2")?.id).toBe("machine.tf2");
    expect(resolveHostModule(modules, "tf2")).toBeNull();
    expect(resolveHostModule(modules, "teamfortress2")).toBeNull();
  });
});

describe("returning to a selected game", () => {
  const draft = { version: 1 as const, destination: "local", moduleId: "tf2", desiredName: "Friday",
    instanceId: "friday", step: "download" as const };
  it("retains the name and recovery identity until the operation completes", async () => {
    const { shouldResumeSetupDraft } = await import("./setupDraft");
    expect(shouldResumeSetupDraft(draft)).toBe(true);
    expect(shouldResumeSetupDraft({ ...draft, operationId: "failed-operation" }, "failed")).toBe(true);
    expect(shouldResumeSetupDraft(draft, "completed")).toBe(false);
    expect(shouldResumeSetupDraft({ ...draft, step: "join" })).toBe(false);
  });
});
