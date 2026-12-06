export type ServerTarget = { transport: "local" } | { transport: "ssh"; nodeId: string };
export type ServerSource = ServerTarget | { transport: "controller" };

export function serverIdentity(target: ServerSource, serverId: string): string {
  return target.transport === "ssh"
    ? JSON.stringify(["ssh", target.nodeId, serverId])
    : JSON.stringify([target.transport, serverId]);
}

export function serverHref(target: ServerSource, serverId: string, scenarioName?: string | null): string {
  const params = new URLSearchParams();
  if (target.transport !== "ssh") params.set("source", target.transport);
  if (scenarioName) params.set("scenario", scenarioName);
  const path = target.transport === "ssh"
    ? `/nodes/ssh/${encodeURIComponent(target.nodeId)}/servers/${encodeURIComponent(serverId)}`
    : `/servers/${encodeURIComponent(serverId)}`;
  return params.size ? `${path}?${params}` : path;
}

export function createServerHref(target: ServerTarget, scenarioName?: string | null): string {
  const params = new URLSearchParams();
  if (target.transport === "ssh") {
    params.set("target", "ssh");
    params.set("nodeId", target.nodeId);
  }
  if (scenarioName) params.set("scenario", scenarioName);
  const search = params.toString();
  return `/servers/create${search ? `?${search}` : ""}`;
}
