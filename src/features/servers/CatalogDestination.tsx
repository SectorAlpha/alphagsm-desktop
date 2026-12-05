import type { ComponentType } from "react";
import { useSearchParams } from "react-router-dom";
import { isTauriRuntime } from "../../platform/runtime";
import { useScreenshotScenario, type ScreenshotScenario } from "../demo/scenarios";
import { useLocalEnvironment, type LocalEnvironmentState } from "../local/useLocalEnvironment";
import { useSshFleet, type SshFleetState } from "../nodes/useSshFleet";

export type CatalogPageProps = {
  destination: string;
  onDestination: (value: string) => void;
  fleet: SshFleetState;
  scenario: ScreenshotScenario | null;
  local?: LocalEnvironmentState;
};

type PageComponent = ComponentType<CatalogPageProps>;

function LiveLocalDestination({ page: Page, ...props }: CatalogPageProps & { page: PageComponent }) {
  const local = useLocalEnvironment();
  return <Page {...props} local={local} />;
}

export function CatalogDestination({ page: Page }: { page: PageComponent }) {
  const [params, setParams] = useSearchParams();
  const scenario = useScreenshotScenario();
  const fleet = useSshFleet();
  const target = params.get("target");
  const invalidTarget = (target !== null && target !== "local" && target !== "ssh")
    || (params.has("nodeId") && target !== "ssh");
  const destination = invalidTarget ? "unavailable" : target === "ssh" ? `ssh:${params.get("nodeId") ?? ""}` : "local";
  function onDestination(value: string) {
    const next = new URLSearchParams(params);
    if (value.startsWith("ssh:")) {
      next.set("target", "ssh");
      next.set("nodeId", value.slice(4));
    } else {
      next.delete("target");
      next.delete("nodeId");
    }
    setParams(next);
  }
  const props = { destination, onDestination, fleet, scenario };
  if (invalidTarget) return <section className="games-page">
    <h2>Choose a computer</h2>
    <p className="status-banner" role="alert">Choose where to install. The computer in this link is unavailable.</p>
    <DestinationSelect {...props} />
  </section>;
  return destination === "local" && !scenario && isTauriRuntime()
    ? <LiveLocalDestination page={Page} {...props} />
    : <Page {...props} local={scenario?.localEnvironmentState} />;
}

export function DestinationSelect({ destination, onDestination, fleet, disabled }:
  Pick<CatalogPageProps, "destination" | "onDestination" | "fleet"> & { disabled?: boolean }) {
  return (
    <label className="form-field">
      <span className="config-editor-label">Where to install</span>
      <select className="fleet-card-select-input" value={destination} disabled={disabled}
        onChange={(event) => onDestination(event.target.value)}>
        {destination === "unavailable" && <option value="unavailable" disabled>Choose a computer</option>}
        <option value="local">This computer</option>
        {destination.startsWith("ssh:") && !fleet.nodes.some((node) => `ssh:${node.id}` === destination)
          ? <option value={destination}>Unavailable SSH machine</option> : null}
        {fleet.nodes.map((node) => <option key={node.id} value={`ssh:${node.id}`}>{node.name} — {node.host}</option>)}
      </select>
    </label>
  );
}
