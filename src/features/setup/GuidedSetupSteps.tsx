import "./GuidedSetupSteps.css";
import type { GuidedSetupStep } from "./setupDraft";
const stages = [["choose", "Choose game"], ["prepare", "Prepare computer"], ["download", "Download server"], ["join", "Start & join"]] as const;
export function GuidedSetupSteps({ current }: { current: GuidedSetupStep }) {
  const currentIndex = stages.findIndex(([id]) => id === current);
  return <nav aria-label="Game setup progress"><ol className="guided-setup-steps">
    {stages.map(([id, label], index) => <li key={id}
      className={index < currentIndex ? "is-complete" : undefined}
      aria-label={index < currentIndex ? `${label} — completed` : undefined}
      aria-current={id === current ? "step" : undefined}>
      <span aria-hidden="true">{index + 1}</span>{label}
    </li>)}
  </ol></nav>;
}
