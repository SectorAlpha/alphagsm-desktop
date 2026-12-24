import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type { SshNode, SshNodeServer } from "../../domain/models";
import { useScreenshotScenario } from "../demo/scenarios";
import { createServerHref, serverHref } from "../servers/serverTargets";
import { isTauriRuntime } from "../../platform/runtime";
import {
  deleteSshNode,
  listSshNodeServers,
  listSshNodes,
  readSshHostKey,
  saveSshNode,
  trustSshHostKey,
} from "./sshNodes";
import { sshFailureKind } from "./sshFailure";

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
  const serverListTokens = useRef<Record<string, number>>({});
  const removedNodeIds = useRef<Set<string>>(new Set());
  const addInFlight = useRef(false);
  const trustInFlight = useRef<Set<string>>(new Set());
  const removeInFlight = useRef<Set<string>>(new Set());
  const [nodes, setNodes] = useState<SshNode[]>([]);
  const [serversByNode, setServersByNode] = useState<Record<string, SshNodeServer[]>>({});
  const [serverListState, setServerListState] = useState<
    Record<string, "loading" | "ready" | "error">
  >({});
  // `reason` is the listing error the key was read for; Trust is offered only while it is shown.
  const [hostKeys, setHostKeys] = useState<Record<string, { line: string; reason: string }>>({});
  const [nodeErrors, setNodeErrors] = useState<Record<string, string>>({});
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

  function nextServerListToken(nodeId: string): number {
    const next = (serverListTokens.current[nodeId] ?? 0) + 1;
    serverListTokens.current[nodeId] = next;
    return next;
  }

  function isCurrentServerList(nodeId: string, token: number): boolean {
    return serverListTokens.current[nodeId] === token && !removedNodeIds.current.has(nodeId);
  }

  async function refreshServers(node: SshNode) {
    const token = nextServerListToken(node.id);
    setServersByNode((current) => omitRecordKey(current, node.id));
    setHostKeys((current) => omitRecordKey(current, node.id));
    setNodeErrors((current) => omitRecordKey(current, node.id));
    setServerListState((current) => ({ ...current, [node.id]: "loading" }));
    try {
      const servers = await listSshNodeServers(node.id);
      if (!isCurrentServerList(node.id, token)) {
        return;
      }
      setServersByNode((current) => ({ ...current, [node.id]: servers }));
      setHostKeys((current) => omitRecordKey(current, node.id));
      setNodeErrors((current) => omitRecordKey(current, node.id));
      setServerListState((current) => ({ ...current, [node.id]: "ready" }));
    } catch (error) {
      if (!isCurrentServerList(node.id, token)) {
        return;
      }
      const message = sshErrorMessage(error);
      // Only an unknown key may be trusted. Plain string errors are matched by their exact text.
      const kind = sshFailureKind(error);
      const untrusted = kind
        ? kind === "host-key-unknown"
        : message === untrustedHostKeyMessage(node.host);
      if (!untrusted) {
        setHostKeys((current) => omitRecordKey(current, node.id));
        setNodeErrors((current) => ({ ...current, [node.id]: message }));
        setServerListState((current) => ({ ...current, [node.id]: "error" }));
        return;
      }

      try {
        const keyLine = await readSshHostKey(node.id);
        if (!isCurrentServerList(node.id, token)) {
          return;
        }
        setHostKeys((current) => ({ ...current, [node.id]: { line: keyLine, reason: message } }));
        setNodeErrors((current) => ({ ...current, [node.id]: message }));
        setServerListState((current) => ({ ...current, [node.id]: "error" }));
      } catch (readError) {
        if (!isCurrentServerList(node.id, token)) {
          return;
        }
        setHostKeys((current) => omitRecordKey(current, node.id));
        setNodeErrors((current) => ({ ...current, [node.id]: sshErrorMessage(readError) }));
        setServerListState((current) => ({ ...current, [node.id]: "error" }));
      }
    }
  }

  useEffect(() => {
    if (!desktop) {
      return;
    }

    let active = true;
    void (async () => {
      try {
        const loaded = await listSshNodes();
        if (!active) {
          return;
        }
        setNodes((current) => {
          const catalog = loaded.filter((node) => !removedNodeIds.current.has(node.id));
          const catalogIds = new Set(catalog.map((node) => node.id));
          const addedWhileLoading = current.filter(
            (node) => !catalogIds.has(node.id) && !removedNodeIds.current.has(node.id),
          );
          return [...catalog, ...addedWhileLoading];
        });
        await Promise.all(
          loaded
            .filter((node) => !removedNodeIds.current.has(node.id))
            .map((node) => refreshServers(node)),
        );
      } catch (error) {
        if (!active) {
          return;
        }
        setFormError(sshErrorMessage(error));
      }
    })();

    return () => {
      active = false;
    };
  }, [desktop]);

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
      nextServerListToken(editingId);
      setServersByNode((current) => omitRecordKey(current, editingId));
      setHostKeys((current) => omitRecordKey(current, editingId));
      setNodeErrors((current) => omitRecordKey(current, editingId));
      setServerListState((current) => ({ ...current, [editingId]: "loading" }));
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
      setNodes((current) => [...current.filter((node) => node.id !== saved.id), saved]);
      resetForm();
      void refreshServers(saved);
    } catch (error) {
      setFormError(sshErrorMessage(error));
      if (editingId) {
        setServerListState((current) => ({ ...current, [editingId]: "error" }));
      }
    } finally {
      addInFlight.current = false;
      setSaving(false);
    }
  }

  async function handleTrust(node: SshNode) {
    const keyLine = hostKeys[node.id]?.line;
    if (
      !keyLine || trustInFlight.current.has(node.id) || removeInFlight.current.has(node.id) ||
      (addInFlight.current && editingId === node.id)
    ) {
      return;
    }

    const token = serverListTokens.current[node.id] ?? 0;
    trustInFlight.current.add(node.id);
    setTrustingIds((current) => ({ ...current, [node.id]: true }));
    try {
      await trustSshHostKey(node.id, keyLine);
      if (!isCurrentServerList(node.id, token) || removeInFlight.current.has(node.id)) {
        return;
      }
      setHostKeys((current) => omitRecordKey(current, node.id));
      await refreshServers(node);
    } catch (error) {
      if (!isCurrentServerList(node.id, token) || removeInFlight.current.has(node.id)) {
        return;
      }
      const message = sshErrorMessage(error);
      if (message === alreadyTrustedHostKeyMessage(node.host)) {
        setHostKeys((current) => omitRecordKey(current, node.id));
      }
      setNodeErrors((current) => ({ ...current, [node.id]: message }));
    } finally {
      trustInFlight.current.delete(node.id);
      setTrustingIds((current) => omitRecordKey(current, node.id));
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
      nextServerListToken(nodeId);
      setNodes((current) => current.filter((node) => node.id !== nodeId));
      setServersByNode((current) => omitRecordKey(current, nodeId));
      setHostKeys((current) => omitRecordKey(current, nodeId));
      setNodeErrors((current) => omitRecordKey(current, nodeId));
      setTrustingIds((current) => omitRecordKey(current, nodeId));
    } catch (error) {
      setFormError(sshErrorMessage(error));
    } finally {
      removeInFlight.current.delete(nodeId);
      setRemovingIds((current) => omitRecordKey(current, nodeId));
    }
  }

  if (scenario)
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

      {desktop ? (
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

          {formError ? (
            <div className="status-banner status-banner-error" role="alert">
              {formError}
            </div>
          ) : null}

          {nodes.length > 0 ? (
            <div className="detail-grid">
              {nodes.map((node) => {
                const servers = serversByNode[node.id] ?? [];
                const hostKey = hostKeys[node.id];
                const nodeError = nodeErrors[node.id];
                const offerTrust = hostKey !== undefined && nodeError === hostKey.reason;
                const listState = serverListState[node.id] ?? "loading";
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
                          className="action-button action-button-secondary"
                          disabled={saving || Boolean(trustingIds[node.id]) || Boolean(removingIds[node.id])}
                          onClick={() => handleEdit(node)}
                          type="button"
                        >
                          Edit connection
                        </button>
                        <button
                          className="action-button action-button-secondary"
                          disabled={Boolean(removingIds[node.id]) || (saving && editingId === node.id)}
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
                      <Link className="action-button" to={createServerHref({ transport: "ssh", nodeId: node.id })}>Create server on this machine</Link>
                      <button
                        className="action-button action-button-secondary"
                        disabled={listState === "loading" || Boolean(trustingIds[node.id]) || Boolean(removingIds[node.id]) || (saving && editingId === node.id)}
                        onClick={() => void refreshServers(node)}
                        type="button"
                      >
                        {listState === "loading"
                          ? "Refreshing servers…"
                          : listState === "error" ? "Retry connection" : "Refresh servers"}
                      </button>
                    </div>

                    {servers.length > 0 ? (
                      <ul>
                        {servers.map((server) => (
                          <li key={server.serverId}>
                            <Link to={serverHref({ transport: "ssh", nodeId: node.id }, server.serverId)}>
                              {server.serverId}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    ) : listState === "loading" ? (
                      <p className="panel-copy">Checking this machine for servers.</p>
                    ) : listState === "ready" && !offerTrust ? (
                      <p className="panel-copy">No servers reported for this machine yet.</p>
                    ) : null}

                    {nodeError ? (
                      <div className="status-banner status-banner-error" role="alert">
                        {nodeError}
                      </div>
                    ) : null}

                    {offerTrust ? (
                      <div className="page-stack">
                        <pre aria-label={`Host key for ${node.host}`}>{hostKey.line}</pre>
                        <div className="button-row">
                          <button
                            className="action-button"
                            disabled={Boolean(trustingIds[node.id]) || Boolean(removingIds[node.id]) || (saving && editingId === node.id)}
                            onClick={() => void handleTrust(node)}
                            type="button"
                          >
                            Trust this host key
                          </button>
                        </div>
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
