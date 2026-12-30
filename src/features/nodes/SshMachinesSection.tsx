import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type { SshNode } from "../../domain/models";
import { useScreenshotScenario } from "../demo/scenarios";
import { createServerHref, serverHref } from "../servers/serverTargets";
import { isTauriRuntime } from "../../platform/runtime";
import {
  deleteSshNode,
  readSshHostKey,
  readSshHostKeyChange,
  replaceSshHostKey,
  saveSshNode,
  testSshNode,
  trustSshHostKey,
  type SshHostKeyChange,
} from "./sshNodes";
import { SshConnectionChecklist, type ConnectionCheck } from "./SshConnectionChecklist";
import type { SshFailureKind } from "./sshFailure";
import { useSshFleet, type SshFleetNodeInventory } from "./useSshFleet";

const DESKTOP_ONLY_SSH_MESSAGE = "SSH nodes are available in the desktop app.";
const SSH_HELPER_TEXT =
  "This connection uses your SSH key or agent. Sector Alpha sign-in is separate.";
const SSH_CONFIG_HELPER_TEXT =
  "SSH config is ignored. Enter the host address here and set any key or jump host explicitly in Advanced connection settings.";

function untrustedHostKeyMessage(host: string): string {
  return `${host}'s host key isn't trusted yet. Review its fingerprint to trust it.`;
}

function alreadyTrustedHostKeyMessage(host: string): string {
  return `Host key for ${host} is already trusted. Refusing to replace it.`;
}

/** Failures that only a change to the connection (or to the jump machine) can fix. */
const EDIT_HINTS: Partial<Record<SshFailureKind, string>> = {
  "auth-rejected": "Check the key or user under Edit connection.",
  "dns-failed": "Check the address under Edit connection.",
  "remote-command-missing": "Set the full path of the remote binary under Edit connection.",
  "remote-path-missing": "Correct the remote data path under Edit connection.",
  "jump-host-key":
    "Add and trust the jump machine first, or change the jump under Edit connection. Then refresh.",
  "jump-host-key-changed":
    "Review the key on the jump machine's own entry, or change the jump under Edit connection. This machine's key is not affected.",
};
const RETRY_KINDS: ReadonlySet<SshFailureKind> = new Set(["timed-out", "unreachable", "refused", "connection-lost"]);
const PRIMARY = "action-button";
const SECONDARY = "action-button action-button-secondary";

/** What was read about a failed machine's host key, for one listing attempt. */
type HostKeyScan = {
  attempt: number | undefined;
  line?: string;
  fingerprint?: string;
  change?: SshHostKeyChange;
  error?: string;
};

function failureKindOf(node: SshNode, inventory: SshFleetNodeInventory | undefined): SshFailureKind | undefined {
  if (!inventory?.error) {
    return undefined;
  }
  // Plain string errors are matched by their exact text.
  return inventory.kind ?? (inventory.error === untrustedHostKeyMessage(node.host) ? "host-key-unknown" : undefined);
}

function sshErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  if (typeof error === "string" && error.length > 0) {
    return error;
  }
  return "SSH node request failed.";
}

function blankToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function parseOptionalPort(value: string): number | null | "invalid" {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (!/^\d+$/.test(trimmed)) {
    return "invalid";
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return "invalid";
  }
  return parsed;
}

function createSshNodeId(): string {
  const uuid = globalThis.crypto?.randomUUID?.() ?? "";
  const normalized = uuid.toLowerCase().replace(/[^a-z0-9-]/g, "");
  if (/^[a-z0-9][a-z0-9-]{0,40}$/.test(normalized)) {
    return normalized.slice(0, 41);
  }
  const fallback = `node-${Date.now().toString(36)}`.toLowerCase().replace(/[^a-z0-9-]/g, "");
  return fallback.slice(0, 41);
}

function SshField({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
}) {
  return (
    <label className="form-field">
      <span className="stat-label">{label}</span>
      <input
        className="command-input"
        onChange={(event) => onChange(event.target.value)}
        type="text"
        value={value}
      />
      {hint ? <span className="panel-copy">{hint}</span> : null}
    </label>
  );
}

function omitRecordKey<T>(current: Record<string, T>, key: string): Record<string, T> {
  if (!(key in current)) {
    return current;
  }
  const next = { ...current };
  delete next[key];
  return next;
}

export function SshMachinesSection() {
  const scenario = useScreenshotScenario();
  const desktop = isTauriRuntime() && !scenario;
  // A scenario with classified failures shows the real cards, with every action disabled.
  const preview = Boolean(scenario?.sshFailureKindsByNode);
  const fleet = useSshFleet();
  const { nodes, inventoryByNode } = fleet;
  const inventoryRef = useRef(inventoryByNode);
  inventoryRef.current = inventoryByNode;
  const scanRequests = useRef(new Map<string, number | undefined>());
  const removedNodeIds = useRef<Set<string>>(new Set());
  const addInFlight = useRef(false);
  const trustInFlight = useRef<Set<string>>(new Set());
  const removeInFlight = useRef<Set<string>>(new Set());
  const checkRequests = useRef(new Map<string, number>());
  const [checks, setChecks] = useState<Record<string, ConnectionCheck>>({});
  const [scans, setScans] = useState<Record<string, HostKeyScan>>({});
  // A failed Trust or Replace, shown in place of the listing error it was offered for.
  const [actionErrors, setActionErrors] = useState<Record<string, { attempt: number | undefined; message: string }>>({});
  const [confirming, setConfirming] = useState<Record<string, number | undefined>>({});
  const [trustingIds, setTrustingIds] = useState<Record<string, boolean>>({});
  const [removingIds, setRemovingIds] = useState<Record<string, boolean>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [user, setUser] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("22");
  const [identityFile, setIdentityFile] = useState("");
  const [jump, setJump] = useState("");
  const [remoteBin, setRemoteBin] = useState("alphagsm");
  const [remoteDataPath, setRemoteDataPath] = useState(".alphagsm/conf");
  const [remoteApiPort, setRemoteApiPort] = useState("");

  function refreshServers(node: SshNode) {
    return fleet.retryNode(node.id);
  }

  /** Forgets a machine's check result, including one still running. */
  function dropCheck(nodeId: string) {
    checkRequests.current.set(nodeId, (checkRequests.current.get(nodeId) ?? 0) + 1);
    setChecks((current) => omitRecordKey(current, nodeId));
  }

  async function testConnection(nodeId: string) {
    const request = (checkRequests.current.get(nodeId) ?? 0) + 1;
    checkRequests.current.set(nodeId, request);
    setChecks((current) => ({ ...current, [nodeId]: {} }));
    let result: ConnectionCheck;
    try {
      result = { health: await testSshNode(nodeId) };
    } catch (error) {
      result = { error: sshErrorMessage(error) };
    }
    if (checkRequests.current.get(nodeId) === request) {
      setChecks((current) => ({ ...current, [nodeId]: result }));
    }
  }

  useEffect(() => {
    if (!desktop) {
      return;
    }
    for (const node of nodes) {
      const inventory = inventoryByNode[node.id];
      const kind = failureKindOf(node, inventory);
      if (!inventory || (kind !== "host-key-unknown" && kind !== "host-key-changed")) {
        continue;
      }
      const attempt = inventory.attempt;
      if (scanRequests.current.get(node.id) === attempt) {
        continue;
      }
      scanRequests.current.set(node.id, attempt);
      const scan: Promise<Omit<HostKeyScan, "attempt">> = kind === "host-key-unknown"
        ? readSshHostKey(node.id)
        : readSshHostKeyChange(node.id).then((change) => ({ change }));
      void scan
        .catch((error: unknown) => ({ error: sshErrorMessage(error) }))
        .then((result) => {
          if (scanRequests.current.get(node.id) === attempt) {
            setScans((current) => ({ ...current, [node.id]: { attempt, ...result } }));
          }
        });
    }
  }, [desktop, nodes, inventoryByNode]);

  function resetForm() {
    setEditingId(null);
    setName("");
    setUser("");
    setHost("");
    setPort("22");
    setIdentityFile("");
    setJump("");
    setRemoteBin("alphagsm");
    setRemoteDataPath(".alphagsm/conf");
    setRemoteApiPort("");
    setFormError(null);
  }

  function handleEdit(node: SshNode) {
    if (addInFlight.current || trustInFlight.current.has(node.id) || removeInFlight.current.has(node.id)) {
      return;
    }
    setEditingId(node.id);
    setName(node.name);
    setUser(node.user);
    setHost(node.host);
    setPort(String(node.port));
    setIdentityFile(node.identityFile ?? "");
    setJump(node.jump ?? "");
    setRemoteBin(node.remoteBin);
    setRemoteDataPath(node.remoteDataPath);
    setRemoteApiPort(node.remoteApiPort === null ? "" : String(node.remoteApiPort));
    setFormError(null);
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      addInFlight.current ||
      (editingId !== null && (trustInFlight.current.has(editingId) || removeInFlight.current.has(editingId)))
    ) {
      return;
    }

    const trimmedHost = host.trim();
    const trimmedUser = user.trim();
    const trimmedName = name.trim();
    if (trimmedHost.length === 0 || trimmedUser.length === 0) {
      setFormError("SSH host and SSH user are required.");
      return;
    }

    const parsedPort = parseOptionalPort(port);
    const parsedApiPort = parseOptionalPort(remoteApiPort);
    if (parsedPort === "invalid" || parsedApiPort === "invalid") {
      setFormError("SSH port and remote API port must be empty or a number from 1 to 65535.");
      return;
    }

    addInFlight.current = true;
    setSaving(true);
    setFormError(null);
    if (editingId) {
      fleet.suspendNode(editingId);
      dropCheck(editingId);
    }
    try {
      const saved = await saveSshNode({
        id: editingId ?? createSshNodeId(),
        name: trimmedName || trimmedHost,
        user: trimmedUser,
        host: trimmedHost,
        port: parsedPort,
        identityFile: blankToNull(identityFile),
        jump: blankToNull(jump),
        remoteBin: blankToNull(remoteBin),
        remoteDataPath: blankToNull(remoteDataPath),
        remoteApiPort: parsedApiPort,
      });
      if (removedNodeIds.current.has(saved.id)) {
        return;
      }
      fleet.saveNode(saved);
      resetForm();
      // Saved already: whatever the check finds is only reported.
      void testConnection(saved.id);
    } catch (error) {
      setFormError(sshErrorMessage(error));
      if (editingId) {
        void fleet.retryNode(editingId);
      }
    } finally {
      addInFlight.current = false;
      setSaving(false);
    }
  }

  /** Runs Trust or Replace for one machine, then lists it again. */
  async function changeHostKey(node: SshNode, change: () => Promise<void>) {
    if (
      trustInFlight.current.has(node.id) || removeInFlight.current.has(node.id) ||
      (addInFlight.current && editingId === node.id)
    ) {
      return;
    }

    const attempt = inventoryRef.current[node.id]?.attempt;
    const stale = () => removedNodeIds.current.has(node.id) || removeInFlight.current.has(node.id)
      || inventoryRef.current[node.id]?.attempt !== attempt;
    trustInFlight.current.add(node.id);
    setTrustingIds((current) => ({ ...current, [node.id]: true }));
    try {
      await change();
      // An earlier check ran against the old trust.
      dropCheck(node.id);
      if (!stale()) {
        await refreshServers(node);
      }
    } catch (error) {
      if (stale()) {
        return;
      }
      const message = sshErrorMessage(error);
      if (message === alreadyTrustedHostKeyMessage(node.host)) {
        setScans((current) => omitRecordKey(current, node.id));
      }
      setActionErrors((current) => ({ ...current, [node.id]: { attempt, message } }));
    } finally {
      trustInFlight.current.delete(node.id);
      setTrustingIds((current) => omitRecordKey(current, node.id));
      setConfirming((current) => omitRecordKey(current, node.id));
    }
  }

  async function handleDelete(nodeId: string) {
    if (removeInFlight.current.has(nodeId) || (addInFlight.current && editingId === nodeId)) {
      return;
    }

    removeInFlight.current.add(nodeId);
    setRemovingIds((current) => ({ ...current, [nodeId]: true }));
    setFormError(null);
    if (editingId === nodeId) {
      resetForm();
    }
    try {
      await deleteSshNode(nodeId);
      removedNodeIds.current.add(nodeId);
      fleet.removeNode(nodeId);
      dropCheck(nodeId);
      setScans((current) => omitRecordKey(current, nodeId));
      setActionErrors((current) => omitRecordKey(current, nodeId));
      setTrustingIds((current) => omitRecordKey(current, nodeId));
    } catch (error) {
      setFormError(sshErrorMessage(error));
    } finally {
      removeInFlight.current.delete(nodeId);
      setRemovingIds((current) => omitRecordKey(current, nodeId));
    }
  }

  if (scenario && !preview)
    return (
      <section className="panel page-stack ssh-machines-section" id="ssh-machines">
        <div>
          <p className="eyebrow">SSH</p>
          <h3>Your machines</h3>
        </div>
        <p className="status-banner">
          Preview only. SSH connections require the desktop app without a
          preview scenario.
        </p>
        <div className="ssh-node-grid">
          {(scenario.sshNodes ?? []).map((node) => (
            <article className="detail-card page-stack" key={node.id}>
              <h3>{node.name}</h3>
              <p className="panel-copy">
                {node.user}@{node.host}:{node.port}
              </p>
              <Link
                className="action-button"
                to={createServerHref(
                  { transport: "ssh", nodeId: node.id },
                  scenario.name,
                )}
              >
                Create server on this machine
              </Link>
              <ul>
                {(scenario.sshServersByNode?.[node.id] ?? []).map((server) => (
                  <li key={server.serverId}>
                    <Link
                      to={serverHref(
                        { transport: "ssh", nodeId: node.id },
                        server.serverId,
                        scenario.name,
                      )}
                    >
                      {server.serverId}
                    </Link>
                  </li>
                ))}
              </ul>
              {scenario.sshErrorsByNode?.[node.id] ? (
                <p className="status-banner status-banner-error" role="alert">
                  {scenario.sshErrorsByNode[node.id]}
                </p>
              ) : null}
            </article>
          ))}
        </div>
      </section>
    );

  return (
    <section className="panel page-stack ssh-machines-section" id="ssh-machines">
      <div>
        <p className="eyebrow">SSH</p>
        <h3>Your machines</h3>
      </div>

      {desktop || preview ? (
        <>
          {preview ? (
            <p className="status-banner">
              Preview only. SSH connections require the desktop app without a
              preview scenario.
            </p>
          ) : (
            <>
              <p className="panel-copy">{SSH_HELPER_TEXT}</p>
              <p className="panel-copy">{SSH_CONFIG_HELPER_TEXT}</p>
              <form className="page-stack ssh-connection-form" onSubmit={(event) => void handleSave(event)}>
                {editingId ? <p className="eyebrow">Edit connection · {editingId}</p> : null}
                <fieldset className="ssh-connection-fields" disabled={saving}>
                  <div className="inline-form-row">
                    <SshField label="SSH name" onChange={setName} value={name} />
                    <SshField label="SSH user" onChange={setUser} value={user} />
                    <SshField label="SSH host" onChange={setHost} value={host} />
                  </div>
                  <details className="ssh-advanced-settings">
                    <summary>Advanced connection settings</summary>
                    <div className="inline-form-row">
                      <SshField label="SSH port" onChange={setPort} value={port} />
                      <SshField
                        hint="The identity file must be an absolute path, such as /home/me/.ssh/id_ed25519."
                        label="SSH identity file"
                        onChange={setIdentityFile}
                        value={identityFile}
                      />
                      <SshField label="SSH jump" onChange={setJump} value={jump} />
                      <SshField label="Remote binary" onChange={setRemoteBin} value={remoteBin} />
                      <SshField label="Remote data path" onChange={setRemoteDataPath} value={remoteDataPath} />
                      <SshField label="Remote API port" onChange={setRemoteApiPort} value={remoteApiPort} />
                    </div>
                  </details>
                </fieldset>
                <div className="button-row">
                  <button
                    className="action-button"
                    disabled={saving || Boolean(editingId && (trustingIds[editingId] || removingIds[editingId]))}
                    type="submit"
                  >
                    {saving
                      ? (editingId ? "Saving changes…" : "Adding SSH node...")
                      : editingId ? "Save changes" : "Add SSH node"}
                  </button>
                  {editingId ? (
                    <button className="action-button action-button-secondary" disabled={saving} onClick={resetForm} type="button">
                      Cancel
                    </button>
                  ) : null}
                </div>
              </form>
            </>
          )}

          {formError || fleet.error ? (
            <div className="status-banner status-banner-error" role="alert">
              {formError ?? fleet.error}
            </div>
          ) : null}

          {nodes.length > 0 ? (
            <div className="detail-grid">
              {nodes.map((node) => {
                const inventory = inventoryByNode[node.id];
                const servers = inventory?.servers ?? [];
                const loading = inventory?.loading ?? true;
                const listError = loading ? null : inventory?.error ?? null;
                const kind = loading ? undefined : failureKindOf(node, inventory);
                const nodeScan: HostKeyScan | undefined = preview
                  ? { attempt: inventory?.attempt, ...scenario?.sshHostKeyScansByNode?.[node.id] }
                  : scans[node.id];
                const scan = nodeScan?.attempt === inventory?.attempt && listError ? nodeScan : undefined;
                const actionError = node.id in actionErrors && actionErrors[node.id].attempt === inventory?.attempt && listError
                  ? actionErrors[node.id].message : undefined;
                // The changed-key warning is never replaced: a later scan or Replace error goes under it.
                const keepWarning = kind === "host-key-changed" || kind === "jump-host-key-changed";
                const followUpError = actionError ?? scan?.error;
                const nodeError = keepWarning ? listError : followUpError ?? listError;
                const offeredLine = actionError === undefined && kind === "host-key-unknown" ? scan?.line : undefined;
                const change = actionError === undefined && kind === "host-key-changed" ? scan?.change : undefined;
                const editHint = kind ? EDIT_HINTS[kind] : undefined;
                const busy = preview || Boolean(trustingIds[node.id]) || Boolean(removingIds[node.id]) || (saving && editingId === node.id);
                const check = checks[node.id];
                const testing = check !== undefined && !check.health && !check.error;
                const refreshLabel = loading ? "Refreshing servers…"
                  : !listError || editHint || kind === "host-key-changed" ? "Refresh servers"
                  : kind === "still-running" ? "Check status" : "Retry connection";
                const refreshIsNextStep = kind !== undefined && (kind === "still-running" || RETRY_KINDS.has(kind));
                return (
                  <article className="detail-card page-stack" key={node.id}>
                    <div className="server-card-header">
                      <div>
                        <p className="eyebrow">
                          {node.user}@{node.host}:{node.port}
                        </p>
                        <h3>{node.name}</h3>
                        <p className="server-subtitle">{node.id}</p>
                      </div>
                      <div className="button-row">
                        <button
                          className={editHint ? PRIMARY : SECONDARY}
                          disabled={preview || saving || Boolean(trustingIds[node.id]) || Boolean(removingIds[node.id])}
                          onClick={() => handleEdit(node)}
                          type="button"
                        >
                          Edit connection
                        </button>
                        <button
                          className="action-button action-button-secondary"
                          disabled={preview || Boolean(removingIds[node.id]) || (saving && editingId === node.id)}
                          onClick={() => void handleDelete(node.id)}
                          type="button"
                        >
                          Remove {node.name}
                        </button>
                      </div>
                    </div>

                    <dl className="detail-list ssh-connection-details">
                      <div><dt>Remote binary</dt><dd>{node.remoteBin}</dd></div>
                      <div><dt>Remote data path</dt><dd>{node.remoteDataPath}</dd></div>
                    </dl>
                    <div className="button-row">
                      <Link className="action-button" to={createServerHref({ transport: "ssh", nodeId: node.id }, scenario?.name)}>Create server on this machine</Link>
                      {kind === "client-missing" ? null : (
                        <button
                          className={refreshIsNextStep ? PRIMARY : SECONDARY}
                          disabled={loading || busy}
                          onClick={() => void refreshServers(node)}
                          type="button"
                        >
                          {refreshLabel}
                        </button>
                      )}
                      <button
                        className={SECONDARY}
                        disabled={testing || busy}
                        onClick={() => void testConnection(node.id)}
                        type="button"
                      >
                        {testing ? "Testing connection…" : "Test connection"}
                      </button>
                    </div>

                    {check ? <SshConnectionChecklist check={check} host={node.host} name={node.name} /> : null}

                    {servers.length > 0 ? (
                      <>
                        {listError && inventory?.lastSeen ? (
                          <p className="panel-copy">Last seen {new Date(inventory.lastSeen).toLocaleTimeString()}</p>
                        ) : null}
                        <ul>
                          {servers.map((server) => (
                            <li key={server.serverId}>
                              <Link to={serverHref({ transport: "ssh", nodeId: node.id }, server.serverId, scenario?.name)}>
                                {server.serverId}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : loading ? (
                      <p className="panel-copy">Checking this machine for servers.</p>
                    ) : !listError ? (
                      <p className="panel-copy">No servers reported for this machine yet.</p>
                    ) : null}

                    {nodeError ? (
                      <div className="status-banner status-banner-error" role="alert">
                        {nodeError}
                        {keepWarning && followUpError ? <p>{followUpError}</p> : null}
                      </div>
                    ) : null}

                    {editHint ? <p className="panel-copy">{editHint}</p> : null}
                    {kind === "client-missing" ? (
                      <p className="panel-copy">
                        Install the OpenSSH client on this computer, then restart AlphaGSM Desktop.
                      </p>
                    ) : null}

                    {offeredLine !== undefined ? (
                      <div className="page-stack">
                        <dl className="detail-list">
                          <div><dt>Offered fingerprint</dt><dd><strong>{scan?.fingerprint}</strong></dd></div>
                        </dl>
                        <p className="panel-copy">
                          Trust it only if it matches the fingerprint shown on {node.host} itself.
                        </p>
                        <pre aria-label={`Host key for ${node.host}`}>{offeredLine}</pre>
                        <div className="button-row">
                          <button
                            className="action-button"
                            disabled={busy}
                            onClick={() => void changeHostKey(node, () => trustSshHostKey(node.id, offeredLine))}
                            type="button"
                          >
                            Trust this host key
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {change ? (
                      <div className="page-stack">
                        <dl className="detail-list">
                          <div><dt>Trusted key type</dt><dd>{change.oldKeyType}</dd></div>
                          <div><dt>Trusted fingerprint</dt><dd>{change.oldFingerprint}</dd></div>
                          <div><dt>Offered key type</dt><dd>{change.newKeyType}</dd></div>
                          <div><dt>Offered now</dt><dd>{change.newFingerprint}</dd></div>
                        </dl>
                        {change.oldFingerprint === change.newFingerprint ? (
                          <p className="panel-copy">The key offered now matches the trusted one. Refresh to try again.</p>
                        ) : confirming[node.id] === inventory?.attempt && node.id in confirming ? (
                          <>
                            <p className="panel-copy">
                              Replace the trusted key only if you expected it to change, for example after
                              rebuilding {node.host}, and the new fingerprint matches the one on that machine.
                            </p>
                            <div className="button-row">
                              <button
                                className="action-button"
                                disabled={busy}
                                onClick={() => void changeHostKey(node, () =>
                                  replaceSshHostKey(node.id, change.oldFingerprint, change.newFingerprint))}
                                type="button"
                              >
                                Yes, replace the trusted key
                              </button>
                              <button
                                className="action-button action-button-secondary"
                                disabled={busy}
                                onClick={() => setConfirming((current) => omitRecordKey(current, node.id))}
                                type="button"
                              >
                                Keep the old key
                              </button>
                            </div>
                          </>
                        ) : (
                          <div className="button-row">
                            <button
                              className="action-button action-button-secondary"
                              disabled={busy}
                              onClick={() => setConfirming((current) => ({ ...current, [node.id]: inventory?.attempt }))}
                              type="button"
                            >
                              Replace trusted key
                            </button>
                          </div>
                        )}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          ) : null}
        </>
      ) : (
        <p>{DESKTOP_ONLY_SSH_MESSAGE}</p>
      )}
    </section>
  );
}
