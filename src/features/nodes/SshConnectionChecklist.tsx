import type { SshNodeHealth } from "./sshNodes";

/** The result of one connection check, or why there is none yet. */
export type ConnectionCheck = { health?: SshNodeHealth; error?: string };

function rows(host: string, health: SshNodeHealth) {
  const { reachable } = health;
  const connection = {
    label: "Connection",
    state: reachable.ok ? "OK" : "Problem",
    detail: reachable.failure?.message ?? `Connected to ${host}`,
  };
  // Nothing else was looked at on a machine that could not be reached.
  if (!reachable.ok) {
    return [connection];
  }
  const row = (label: string, check: { ok: boolean; detail: string }, failed = "Problem") => ({
    label,
    state: check.ok ? "OK" : failed,
    detail: check.detail,
  });
  return [
    connection,
    row("AlphaGSM", health.alphagsm),
    row("Python", health.python),
    // Without GNU timeout the machine is still usable.
    row("GNU timeout", health.timeoutCmd, "Warning"),
    row("Data folder", health.dataPath),
  ];
}

export function SshConnectionChecklist({
  name,
  host,
  check,
}: {
  name: string;
  host: string;
  check: ConnectionCheck;
}) {
  if (check.error) {
    return (
      <div className="status-banner status-banner-error" role="alert">
        Connection check failed: {check.error}
      </div>
    );
  }
  if (!check.health) {
    return <p className="panel-copy" role="status">Testing the connection…</p>;
  }
  return (
    <ul aria-label={`Connection check for ${name}`} className="ssh-check-list">
      {rows(host, check.health).map((row) => (
        <li key={row.label}>
          <strong>{row.label}</strong>
          <span className={row.state === "OK" ? "ssh-check-ok" : "ssh-check-bad"}>{row.state}</span>
          <span>{row.detail}</span>
        </li>
      ))}
    </ul>
  );
}
