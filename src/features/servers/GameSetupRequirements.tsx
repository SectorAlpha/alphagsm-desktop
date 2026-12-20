import { useEffect, useState } from "react";
import { inspectLocalGameRequirements, type GameSetupValues, type LocalGameRequirements } from "../setup/gameRequirementsApi";

interface Props {
  moduleId: string;
  enabled: boolean;
  disabled: boolean;
  onChange: (values: GameSetupValues) => void;
  onReady: (ready: boolean) => void;
  hideOptionalDirectory?: boolean;
}

export function GameSetupRequirements({ moduleId, enabled, disabled, onChange, onReady, hideOptionalDirectory = false }: Props) {
  const [report, setReport] = useState<LocalGameRequirements | null>(null);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [validation, setValidation] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setReport(null); setError(false); setInputs({}); setValidation(null);
    onChange({}); onReady(!enabled);
    if (enabled) void inspectLocalGameRequirements(moduleId).then((metadata) => {
      if (!active) return;
      if (metadata.moduleId !== moduleId) { setError(true); return; }
      setReport(metadata);
      onReady(!metadata.requiresManualSetup && !metadata.fields.some((field) => field.required));
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [moduleId, enabled, revision, onChange, onReady, hideOptionalDirectory]);

  function update(key: string, value: string) {
    const next = { ...inputs, [key]: value };
    setInputs(next);
    const values: GameSetupValues = {};
    let message: string | null = null;
    if (next.port) {
      const port = Number(next.port);
      if (!/^\d+$/.test(next.port) || !Number.isInteger(port) || port < 1 || port > 65535) message = "Enter a game port between 1 and 65535.";
      else values.port = port;
    }
    if (next.directory) {
      values.directory = next.directory;
      if (report?.directoryRequiresPort && values.port === undefined) message = "Enter a game port to use a custom installation folder.";
      else if (!/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(next.directory) || /[\x00-\x1f\x7f]/.test(next.directory)) message = "Enter an absolute installation folder on this computer.";
    }
    if (next.version) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/.test(next.version)) message = "Use a game version containing letters, numbers, periods, underscores, plus signs or hyphens.";
      else values.version = next.version;
    }
    const missingRequired = report?.fields.some((field) => field.required && !next[field.key]);
    setValidation(message);
    onChange(values);
    onReady(!message && !missingRequired && !report?.requiresManualSetup);
  }

  if (!enabled) return null;
  if (error) return <div className="status-banner status-banner-error" role="alert">
    <p>Game setup choices could not be read. Check again before downloading.</p>
    <button type="button" className="action-button action-button-secondary" disabled={disabled} onClick={() => setRevision((value) => value + 1)}>Check game options again</button>
  </div>;
  if (!report) return <p className="install-hint" role="status">Checking this game's setup choices...</p>;
  const fields = report.fields.filter((field) => !(hideOptionalDirectory && field.key === "directory" && !field.required));
  return <section className="page-stack" aria-label="Game setup requirements">
    {report.requiresManualSetup && <p className="status-banner status-banner-error" role="alert">Guided download is unavailable for this game's required setup inputs. Register it first, then review its supported configuration in Settings.</p>}
    {Boolean(report.declarations?.length) && <section className="detail-card page-stack" aria-label="Declared game requirements">
      <h3>Before you download</h3>
      <p className="install-hint">AlphaGSM lists these requirements for this game. They have not been checked on this computer.</p>
      {report.declarations?.map((declaration) => <div key={declaration.id}>
        <h4>{declaration.title}</h4>
        {declaration.details.map((detail, index) => <p className="install-hint" key={index}>{detail}</p>)}
      </div>)}
    </section>}
    {fields.length > 0 && <details className="install-options" open={fields.some((field) => field.required) || undefined}>
      <summary>Game setup options</summary>
      <p className="install-hint">Leave these optional choices blank to use the game's defaults. Changes here are not saved when you leave this page.</p>
      {fields.map((field) => <label className="form-field" key={field.key}>
        <span>{field.label}</span>
        <input className="command-input" aria-label={field.label} disabled={disabled} type={field.valueType === "integer" ? "number" : "text"}
          min={field.valueType === "integer" ? 1 : undefined} max={field.valueType === "integer" ? 65535 : undefined}
          maxLength={field.key === "directory" ? 4096 : 80} required={field.required} value={inputs[field.key] ?? ""}
          onChange={(event) => update(field.key, event.target.value)} aria-describedby={`game-option-${field.key}`} />
        <span id={`game-option-${field.key}`} className="install-hint">{field.description}{field.key === "directory" && report.directoryRequiresPort ? " A custom folder also needs an explicit game port." : ""}</span>
      </label>)}
      {validation && <p role="alert" className="status-banner status-banner-error">{validation}</p>}
    </details>}
    {(!report.requirementsKnown || report.unsupportedInputs.length > 0) && <details className="install-options">
      <summary>About game requirements</summary>
      {!report.requirementsKnown && <p className="install-hint">Additional requirements remain unverified, including disk space, complete computer dependencies and any undeclared operating system or CPU support.</p>}
      <p className="install-hint">Steam download accounts use Runtime & Config. Follow the publisher setup instructions for each server's tokens and files.</p>
      {report.unsupportedInputs.length > 0 && <p className="install-hint">Some module setup options are outside this guided installer. Use the game's default download or review its supported configuration after registration.</p>}
    </details>}
  </section>;
}
