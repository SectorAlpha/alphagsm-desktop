import { useEffect, useRef, useState } from "react";
import { chooseInstallationFolder, getInstallationFolder, installationPath, saveInstallationFolder, validInstallationFolder } from "./installationFolders";
export type InstallationFolderChoice = { ready: boolean; installDirectory?: string; effectiveDirectory?: string };
type Props = {
  nodeId: string | null;
  serverId: string;
  libraryOnly?: boolean;
  enabled: boolean;
  disabled: boolean;
  explicitDirectory?: string;
  onChange: (choice: InstallationFolderChoice) => void;
};

export function InstallationFolderSettings(props: Props) {
  return <MachineInstallationFolder key={JSON.stringify([props.nodeId, props.enabled])} {...props} />;
}

function MachineInstallationFolder({ nodeId, serverId, enabled, disabled, explicitDirectory, onChange, libraryOnly = false }: Props) {
  const [root, setRoot] = useState<string | null>(null);
  const [draftRoot, setDraftRoot] = useState("");
  const [override, setOverride] = useState(false);
  const [folder, setFolder] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const mounted = useRef(false);
  const remote = nodeId !== null;
  const locked = disabled || saving || browsing;
  const validRoot = validInstallationFolder(draftRoot, remote);
  const custom = explicitDirectory || (override ? folder : undefined);
  const validCustom = custom === undefined || validInstallationFolder(custom, remote, false);
  const ready = enabled && !loading && !saving && !browsing && root !== null && validRoot && draftRoot === root && validCustom && Boolean(serverId);
  const selected = explicitDirectory || (override ? folder : root === null ? "" : installationPath(root, serverId));

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    if (enabled) void getInstallationFolder(nodeId).then((preference) => {
      if (!active) return;
      setRoot(preference.folder);
      setDraftRoot(preference.folder);
    }).catch((failure) => { if (active) setError(failure instanceof Error ? failure.message : String(failure)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [enabled, nodeId, revision]);
  useEffect(() => {
    onChange(ready ? { ready: true, effectiveDirectory: selected, ...(override && !explicitDirectory ? { installDirectory: folder } : {}) } : { ready: false });
  }, [ready, selected, override, explicitDirectory, folder, onChange]);

  async function save() {
    if (locked || !validRoot || draftRoot === root) return;
    setSaving(true); setError(null);
    try {
      const saved = await saveInstallationFolder(nodeId, draftRoot);
      if (mounted.current) { setRoot(saved.folder); setDraftRoot(saved.folder); }
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally { if (mounted.current) setSaving(false); }
  }
  async function browse(forServer: boolean) {
    if (remote || locked) return;
    setBrowsing(true); setError(null);
    try {
      const chosen = await chooseInstallationFolder((forServer ? folder || selected : draftRoot) || null);
      if (chosen !== null && mounted.current) {
        if (forServer) setFolder(chosen); else setDraftRoot(chosen);
      }
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally { if (mounted.current) setBrowsing(false); }
  }
  if (!enabled) return null;
  return <section className="detail-card page-stack" aria-label="Installation folder">
    <h3>Installation folder</h3>
    <p className="install-hint">New servers get their own folder here. Existing servers stay where they are.</p>
    {loading ? <p className="install-hint" role="status">Loading folder settings...</p> : root !== null && <>
      <label className="form-field"><span>Default folder for new servers</span>
        <input className="command-input" value={draftRoot} disabled={locked} onChange={(event) => setDraftRoot(event.target.value)} />
      </label>
      {remote && <p className="install-hint">Enter a folder on the selected remote machine, starting with /.</p>}
      <div className="button-row">
        {!remote && <button className="action-button action-button-secondary" type="button" aria-label="Browse default folder" disabled={locked} onClick={() => void browse(false)}>Browse...</button>}
        <button className="action-button action-button-secondary" type="button" disabled={locked || !validRoot || draftRoot === root} onClick={() => void save()}>{saving ? "Saving folder..." : "Save default folder"}</button>
      </div>
      {draftRoot !== root && <p className="install-hint">{libraryOnly ? "Save to use this folder for future installations." : "Save the default folder before installing."}</p>}
      {!libraryOnly && !explicitDirectory && <label className="checkbox-row"><input type="checkbox" checked={override} disabled={locked} onChange={(event) => setOverride(event.target.checked)} /><span>Use a different folder for this server</span></label>}
      {override && !explicitDirectory && <>
        <label className="form-field"><span>Server installation folder</span><input className="command-input" value={folder} disabled={locked} onChange={(event) => setFolder(event.target.value)} /></label>
        {!remote && <button className="action-button action-button-secondary" aria-label="Browse server installation folder" type="button" disabled={locked} onClick={() => void browse(true)}>Browse...</button>}
      </>}
      {(!validRoot || !validCustom) && <p role="alert" className="status-banner status-banner-error">Enter a full folder path for this server on the selected machine.</p>}
      {explicitDirectory && <p className="install-hint">This game's folder choice will be used.</p>}
      {!libraryOnly && <>
        <p className="install-hint">Server installation path</p>
        <output aria-label="Selected installation folder" className="command-preview">{selected || "Choose a folder"}</output>
      </>}
    </>}
    {error && <p role="alert" className="status-banner status-banner-error">{error}</p>}
    {!loading && root === null && <button className="action-button action-button-secondary" type="button" disabled={locked} onClick={() => setRevision((value) => value + 1)}>Retry folder settings</button>}
  </section>;
}
