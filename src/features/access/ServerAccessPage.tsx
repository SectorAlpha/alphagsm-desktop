import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { isTauriRuntime } from "../../platform/runtime";
import { useScreenshotScenario } from "../demo/scenarios";
import { accessActions, actionLabels, grantFor, importControlProfile, listControlProfiles, removeControlProfile, requestControl, type AccessAction, type AccessGrant, type AccessList, type AccessResource, type ControlJob, type ControlProfile } from "./controlAccess";
import { errorMessage } from "../../platform/errors";
import "../settings/settings.css";
import "./access.css";

const failureMessage = (failure: unknown) => errorMessage(failure, "Server access is unavailable.");
const grantTime = (value: number) => new Date(value * 1000).toLocaleString();
const STALE_ACCESS = "Access could not be refreshed. Saved server data has been cleared.";
/** Minimum gap between the starts of two `access.list` refreshes. Refreshes never overlap. */
const ACCESS_POLL_MS = 2_000;
/**
 * Display-staleness bound: how long a reply keeps the page's servers, logs and job visible, measured from
 * when its request started. It must outlast the 12 s native request timeout (a remote profile opens a
 * fresh SSH connection per refresh), or slow but healthy refreshes would keep wiping the page. It only
 * limits what stays on screen; the broker re-authorizes every operation server-side.
 */
const ACCESS_FRESHNESS_MS = 15_000;

/**
 * The parts of an access list that decide what this client may see or do. Runtime fields that change when
 * a server is started or restarted (its container and incarnation) are left out so they do not wipe the page.
 */
function accessSignature(access: AccessList): string {
  const resources = access.resources.map(({ containerId, incarnation, ...rest }) => rest);
  return JSON.stringify({ resources, grants: access.grants, issuedGrants: access.issuedGrants ?? null });
}

export function ServerAccessPage() {
  const scenario = useScreenshotScenario();
  const native = isTauriRuntime() && !scenario;
  return <section className="panel page-stack general-settings server-access">
    <header><p className="eyebrow">Settings</p><h2>Server access</h2><p className="panel-copy">Operate servers shared with you and pass on only the access you are allowed to share.</p><Link to="/settings">General settings</Link></header>
    {native ? <AccessWorkspace /> : <p className="status-banner">Open the desktop app outside preview to save an access profile or operate shared servers.</p>}
  </section>;
}

function AccessWorkspace() {
  const [profiles, setProfiles] = useState<ControlProfile[]>([]);
  const [profileId, setProfileId] = useState("");
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [access, setAccess] = useState<AccessList | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [status, setStatus] = useState<Record<string, boolean>>({});
  const [job, setJob] = useState<ControlJob | null>(null);
  const [logTarget, setLogTarget] = useState<{ resourceId: string; grantId: string } | null>(null);
  const [logs, setLogs] = useState("");
  const generation = useRef(0);
  const validUntil = useRef(0);
  const profile = profiles.find(entry => entry.id === profileId);

  useEffect(() => {
    let active = true;
    void listControlProfiles().then(next => {
      if (!active) return;
      setProfiles(next); setProfileId(current => next.some(entry => entry.id === current) ? current : next[0]?.id ?? "");
    }).catch(failure => { if (active) setProfileError(failureMessage(failure)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  function clearSensitive() {
    generation.current += 1; validUntil.current = 0;
    setAccess(null); setStatus({}); setLogs(""); setLogTarget(null); setJob(null); setBusy(false); setNotice(null);
  }
  function invalidate(failure: unknown) { clearSensitive(); setAccessError(failureMessage(failure)); }

  useEffect(() => {
    clearSensitive(); setAccessError(null);
    if (!profileId) return;
    let active = true; let expiry: ReturnType<typeof setTimeout> | undefined; let poll: ReturnType<typeof setTimeout> | undefined;
    let previous = "";
    function expire() { previous = ""; clearTimeout(expiry); invalidate(new Error(STALE_ACCESS)); }
    async function refresh() {
      const started = Date.now();
      const version = generation.current;
      const requestDeadline = started + ACCESS_FRESHNESS_MS;
      try {
        const next = await requestControl<AccessList>(profileId, "access.list", {});
        if (active && version === generation.current) {
          const remaining = requestDeadline - Date.now();
          if (remaining <= 0) expire();
          else {
            const signature = accessSignature(next);
            if (signature !== previous) { clearSensitive(); previous = signature; }
            setAccess(next); setAccessError(null); validUntil.current = requestDeadline;
            clearTimeout(expiry);
            // A stalled request cannot keep cached permissions, logs or job results visible.
            expiry = setTimeout(() => { if (active) expire(); }, remaining);
          }
        }
      } catch (failure) {
        if (active && version === generation.current) { previous = ""; clearTimeout(expiry); invalidate(failure); }
      }
      // Refresh sequentially: the next request starts once this one settles, at most every ACCESS_POLL_MS.
      if (active) poll = setTimeout(() => void refresh(), Math.max(0, started + ACCESS_POLL_MS - Date.now()));
    }
    void refresh();
    return () => { active = false; clearTimeout(poll); clearTimeout(expiry); generation.current += 1; validUntil.current = 0; };
    // State returned by a request must not recreate the polling lifecycle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileId, revision]);

  useEffect(() => {
    if (!logTarget || !profileId) return;
    let active = true; let pending = false;
    const version = generation.current;
    async function refreshLogs() {
      if (pending || Date.now() >= validUntil.current) return;
      pending = true;
      try {
        const result = await requestControl<{ text: string }>(profileId, "server.logs", { ...logTarget, lines: 100 });
        if (active && version === generation.current && Date.now() < validUntil.current) setLogs(result.text);
      } catch (failure) { if (active && version === generation.current) invalidate(failure); }
      finally { pending = false; }
    }
    void refreshLogs(); const timer = setInterval(() => void refreshLogs(), 2000);
    return () => { active = false; clearInterval(timer); };
  }, [logTarget, profileId]);

  useEffect(() => {
    if (!job || !["queued", "running"].includes(job.status)) return;
    let active = true; let pending = false; const version = generation.current;
    const timer = setInterval(() => {
      if (pending || Date.now() >= validUntil.current) return;
      pending = true;
      void requestControl<ControlJob>(profileId, "job.get", { jobId: job.id }).then(next => {
        if (active && version === generation.current && Date.now() < validUntil.current) setJob(next);
      }).catch(failure => { if (active && version === generation.current) invalidate(failure); }).finally(() => { pending = false; });
    }, 1000);
    return () => { active = false; clearInterval(timer); };
  }, [job, profileId]);

  async function operate(resource: AccessResource, action: AccessAction) {
    if (!profile || !access || busy || Date.now() >= validUntil.current) return;
    const grant = grantFor(resource, action, access, profile.clientId);
    if (!grant) return;
    if (action === "logs") { setLogs(""); setLogTarget({ resourceId: resource.id, grantId: grant.id }); return; }
    const version = generation.current; setBusy(true); setNotice(null);
    try {
      const result = await requestControl<{ running: boolean } | ControlJob>(profile.id, `server.${action}`, { resourceId: resource.id, grantId: grant.id });
      if (version !== generation.current || Date.now() >= validUntil.current) return;
      if (action === "status" && "running" in result) setStatus(previous => ({ ...previous, [resource.id]: result.running }));
      else setJob(result as ControlJob);
    } catch (failure) { if (version === generation.current) invalidate(failure); }
    finally { if (version === generation.current) setBusy(false); }
  }
  async function share(params: Record<string, unknown>) {
    if (!profile || busy || Date.now() >= validUntil.current) return;
    const version = generation.current; setBusy(true); setNotice(null);
    try {
      await requestControl(profile.id, "grant.issue", params);
      if (version === generation.current) { setRevision(value => value + 1); setNotice("Access shared."); }
    } catch (failure) { if (version === generation.current) invalidate(failure); }
    finally { if (version === generation.current) setBusy(false); }
  }
  async function revoke(grantId: string) {
    if (!profile || busy || Date.now() >= validUntil.current) return;
    const version = generation.current; setBusy(true);
    try {
      await requestControl(profile.id, "grant.revoke", { grantId });
      if (version === generation.current) setRevision(value => value + 1);
    } catch (failure) { if (version === generation.current) invalidate(failure); }
    finally { if (version === generation.current) setBusy(false); }
  }
  async function forget() {
    if (!profile || busy) return;
    const id = profile.id; clearSensitive(); setProfileError(null); setBusy(true);
    try {
      await removeControlProfile(id);
      const next = profiles.filter(entry => entry.id !== id); setProfiles(next); setProfileId(next[0]?.id ?? "");
    } catch (failure) { setProfileError(failureMessage(failure)); }
    finally { setBusy(false); }
  }
  function imported(next: ControlProfile) {
    setProfiles(previous => [...previous.filter(entry => entry.id !== next.id), next]); setProfileId(next.id); setRevision(value => value + 1); setProfileError(null);
  }

  return <>
    <section className="detail-card page-stack" aria-label="Saved access profiles">
      <h3>Saved access</h3><p className="panel-copy">Profiles stay in your operating system keyring. A remote profile uses the saved SSH machine identified by its node ID, with the host key you have already trusted.</p>
      {loading && <p role="status">Reading saved access…</p>}
      {profileError && <p role="alert">{profileError}</p>}
      {profiles.length > 0 ? <><label className="form-field"><span>Access profile</span><select className="fleet-card-select-input" value={profileId} disabled={busy} onChange={event => { clearSensitive(); setProfileId(event.target.value); }}>
        {profiles.map(entry => <option key={entry.id} value={entry.id}>{entry.name}{entry.nodeId ? ` · ${entry.nodeId}` : " · This computer"}</option>)}
      </select></label><div className="button-row"><button type="button" className="action-button action-button-secondary" disabled={busy} onClick={() => { clearSensitive(); setRevision(value => value + 1); }}>Refresh access</button><button type="button" className="action-button action-button-secondary" disabled={busy} onClick={() => void forget()}>Forget profile</button></div></> : !loading && <p className="panel-copy">Add a profile from your server owner to get started.</p>}
    </section>
    <ImportProfile onImported={imported} />
    {accessError && <p role="alert" className="status-banner status-banner-warning">{accessError}</p>}
    {notice && <p role="status">{notice}</p>}
    {profile && <section className="page-stack" aria-label="Authorized servers"><h3>Shared servers</h3>
      {!access && !accessError && <p role="status">Checking your access…</p>}
      {access && access.resources.length === 0 && <p className="panel-copy">No servers are currently shared with this profile.</p>}
      {access?.resources.map(resource => <article key={resource.id} className="detail-card page-stack"><h3>{resource.name}</h3><p className="install-hint">{resource.kind}{status[resource.id] !== undefined ? ` · ${status[resource.id] ? "Running" : "Stopped"}` : ""}</p><div className="button-row">
        {accessActions.filter(action => grantFor(resource, action, access, profile.clientId)).map(action => <button className="action-button action-button-secondary" type="button" disabled={busy} key={action} onClick={() => void operate(resource, action)}>{action === "start" ? "Start" : action === "stop" ? "Stop" : action === "restart" ? "Restart" : actionLabels[action]}</button>)}
      </div></article>)}
    </section>}
    {job && <section className="detail-card page-stack" aria-label="Shared server job"><h3>Server operation</h3><p role="status">Job {job.id}: {job.status}</p>{["queued", "running"].includes(job.status) && <progress aria-label="Server operation progress" />}{job.error && <p role="alert">{job.error}</p>}</section>}
    {logTarget && <section className="detail-card page-stack" aria-label="Shared server logs"><div className="button-row"><h3>Server logs</h3><button className="action-button action-button-secondary" type="button" onClick={() => { setLogTarget(null); setLogs(""); }}>Close logs</button></div><pre className="access-log" aria-live="polite">{logs || "Reading logs…"}</pre><p className="install-hint">Recent output refreshes while access remains valid.</p></section>}
    {access && profile && <Sharing key={`${profile.id}:${revision}:${generation.current}`} access={access} clientId={profile.clientId} busy={busy} onShare={share} onRevoke={revoke} />}
    <p className="install-hint">Server owners create and manage the original access through AlphaGSM control on the server. This page uses only your saved grants. <Link to="/nodes">Review SSH machines</Link>.</p>
  </>;
}

function ImportProfile({ onImported }: { onImported: (profile: ControlProfile) => void }) {
  const [name, setName] = useState(""); const [raw, setRaw] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault(); if (busy || !name.trim() || !raw.trim()) return;
    const input = raw; setRaw(""); setBusy(true); setError(null);
    try { onImported(await importControlProfile(name.trim(), input)); setName(""); }
    catch (failure) { setError(failureMessage(failure)); }
    finally { setBusy(false); }
  }
  return <details className="detail-card" open><summary>Add an access profile</summary><form className="page-stack" onSubmit={event => void submit(event)}>
    <p className="panel-copy">Paste the one-time JSON profile provided by the owner. The text is cleared when you save; a failed import requires pasting it again.</p>
    <label className="form-field"><span>Profile name</span><input className="fleet-card-select-input" value={name} maxLength={80} onChange={event => setName(event.target.value)} autoComplete="off" disabled={busy} /></label>
    <label className="form-field"><span>One-time access profile</span><textarea className="fleet-card-select-input access-import" value={raw} maxLength={16384} onChange={event => setRaw(event.target.value)} autoComplete="off" spellCheck={false} disabled={busy} /></label>
    <button className="action-button" type="submit" disabled={busy || !name.trim() || !raw.trim()}>{busy ? "Saving access…" : "Save access profile"}</button>
    {error && <p role="alert">{error}</p>}
  </form></details>;
}

function Sharing({ access, clientId, busy, onShare, onRevoke }: { access: AccessList; clientId: string; busy: boolean; onShare: (params: Record<string, unknown>) => Promise<void>; onRevoke: (grantId: string) => Promise<void> }) {
  const parents = access.grants.filter(grant => grant.recipient === clientId && grant.active !== false && !grant.revoked && grant.canDelegate && grant.depth > 1 && grant.expiresAt * 1000 > Date.now());
  const [parentId, setParentId] = useState(parents[0]?.id ?? "");
  const parent = parents.find(grant => grant.id === parentId);
  const [recipient, setRecipient] = useState(""); const [resources, setResources] = useState<string[]>(parent?.resources.filter(id => access.resources.some(resource => resource.id === id)) ?? []);
  const [actions, setActions] = useState<AccessAction[]>([]);
  const [further, setFurther] = useState(false);
  const defaultExpiry = (grant?: AccessGrant) => {
    const time = Math.min(Date.now() + 3_600_000, (grant?.expiresAt ?? 0) * 1000);
    const date = new Date(time); return new Date(time - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  };
  const [expires, setExpires] = useState(defaultExpiry(parent));
  const expiry = new Date(expires).getTime() / 1000;
  const canShare = parent && recipient.trim() && resources.length > 0 && resources.every(id => parent.resources.includes(id)) && actions.length > 0 && actions.every(action => parent.actions.includes(action)) && expiry > Date.now() / 1000 && expiry <= parent.expiresAt;
  const own = (access.issuedGrants ?? access.grants).filter(grant => grant.issuer === clientId);
  return <section className="detail-card page-stack" aria-label="Share server access"><h3>Share access</h3>
    {parents.length ? <form className="page-stack" onSubmit={event => { event.preventDefault(); if (canShare && parent) void onShare({ recipient: recipient.trim(), resources, actions, expiresAt: expiry, parentId: parent.id, canDelegate: further && parent.depth > 2, depth: further && parent.depth > 2 ? parent.depth - 1 : 1 }); }}>
      <p className="panel-copy">Choose fewer permissions, the servers to share and an expiry within your own grant. The server checks every request.</p>
      <label className="form-field"><span>Parent grant</span><select className="fleet-card-select-input" value={parentId} disabled={busy} onChange={event => { const next = parents.find(grant => grant.id === event.target.value); setParentId(event.target.value); setActions([]); setResources(next?.resources.filter(id => access.resources.some(resource => resource.id === id)) ?? []); setExpires(defaultExpiry(next)); setFurther(false); }}>{parents.map(grant => <option key={grant.id} value={grant.id}>{grant.id} · until {grantTime(grant.expiresAt)}</option>)}</select></label>
      <label className="form-field"><span>Recipient client ID</span><input className="fleet-card-select-input" value={recipient} maxLength={128} disabled={busy} onChange={event => setRecipient(event.target.value)} autoComplete="off" /></label>
      <fieldset disabled={busy}><legend>Servers to share</legend>{access.resources.filter(resource => parent?.resources.includes(resource.id)).map(resource => <label className="checkbox-row" key={resource.id}><input type="checkbox" checked={resources.includes(resource.id)} onChange={event => setResources(previous => event.target.checked ? [...previous, resource.id] : previous.filter(id => id !== resource.id))} /><span>{resource.name}</span></label>)}</fieldset>
      <fieldset disabled={busy}><legend>Allowed actions</legend>{accessActions.filter(action => parent?.actions.includes(action)).map(action => <label className="checkbox-row" key={action}><input type="checkbox" checked={actions.includes(action)} onChange={event => setActions(previous => event.target.checked ? [...previous, action] : previous.filter(value => value !== action))} /><span>{actionLabels[action]}</span></label>)}</fieldset>
      <label className="form-field"><span>Access expires</span><input className="fleet-card-select-input" type="datetime-local" value={expires} disabled={busy} onChange={event => setExpires(event.target.value)} /></label>
      {parent && parent.depth > 2 && <label className="checkbox-row"><input type="checkbox" checked={further} disabled={busy} onChange={event => setFurther(event.target.checked)} /><span>Allow the recipient to share a narrower grant</span></label>}
      <button className="action-button" type="submit" disabled={busy || !canShare}>Share selected access</button>
    </form> : <p className="panel-copy">Your current grants allow operating the shared servers. Sharing needs permission from the owner.</p>}
    {own.length > 0 && <section className="page-stack" aria-label="Access you shared"><h4>Access you shared</h4>{own.map(grant => <div key={grant.id} className="access-grant"><p>{grant.recipient} · {grant.actions.map(action => actionLabels[action]).join(", ")} · expires {grantTime(grant.expiresAt)} · {grant.revoked ? "Revoked" : grant.active === false || grant.expiresAt * 1000 <= Date.now() ? "Inactive" : "Active"}</p><button type="button" className="action-button action-button-secondary" disabled={busy || grant.revoked} onClick={() => void onRevoke(grant.id)}>Revoke {grant.id}</button></div>)}</section>}
  </section>;
}
