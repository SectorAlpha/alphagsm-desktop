import { describe, expect, it } from "vitest";
import { createServerHref, serverHref, serverIdentity } from "./serverTargets";

describe("serverTargets", () => {
  it("qualifies local and controller links and keeps provisioning scoped to machines", () => {
    expect(serverIdentity({ transport: "local" }, "tf2-main")).toBe(JSON.stringify(["local", "tf2-main"]));
    expect(serverHref({ transport: "local" }, "tf2/main", "local")).toBe("/servers/tf2%2Fmain?source=local&scenario=local");
    expect(serverHref({ transport: "controller" }, "tf2/main")).toBe("/servers/tf2%2Fmain?source=controller");
    expect(serverIdentity({ transport: "controller" }, "tf2-main")).toBe(JSON.stringify(["controller", "tf2-main"]));
    expect(createServerHref({ transport: "local" }, "local")).toBe("/servers/create?scenario=local");
  });
  it("uses collision-safe machine-scoped identities and individually encoded SSH paths", () => {
    const a = { transport: "ssh" as const, nodeId: "a/b" };
    expect(serverIdentity(a, "c")).toBe(JSON.stringify(["ssh", "a/b", "c"]));
    expect(serverIdentity(a, "c")).not.toBe(serverIdentity({ transport: "ssh", nodeId: "a" }, "b/c"));
    expect(serverHref(a, "tf2/main", "ssh-fleet")).toBe("/nodes/ssh/a%2Fb/servers/tf2%2Fmain?scenario=ssh-fleet");
    expect(createServerHref(a, "ssh-fleet")).toBe("/servers/create?target=ssh&nodeId=a%2Fb&scenario=ssh-fleet");
    expect(createServerHref(a)).toBe("/servers/create?target=ssh&nodeId=a%2Fb");
  });
});
