import { beforeEach, describe, expect, it } from "vitest";
import { getServerDisplayName, saveServerDisplayName } from "./serverNames";
beforeEach(() => localStorage.clear());
describe("server display names", () => {
  it("retains friendly labels for distinct source-qualified instances", () => {
    saveServerDisplayName({ transport: "local" }, "friday-night", "Friday night");
    saveServerDisplayName({ transport: "ssh", nodeId: "west" }, "friday-night", "Friday on West");
    expect(getServerDisplayName({ transport: "local" }, "friday-night")).toBe("Friday night");
    expect(getServerDisplayName({ transport: "ssh", nodeId: "west" }, "friday-night")).toBe("Friday on West");
    expect(getServerDisplayName({ transport: "ssh", nodeId: "east" }, "friday-night")).toBe("friday-night");
  });
  it("ignores an invalid persisted name map", () => {
    localStorage.setItem("alphagsm.serverDisplayNames", "broken");
    expect(getServerDisplayName({ transport: "local" }, "example", "Original name")).toBe("Original name");
  });
});
