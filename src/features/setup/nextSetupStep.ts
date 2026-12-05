import type { SetupCheck } from "../local/api";

export function nextSetupStep(checks: readonly SetupCheck[]) {
  if (checks.length === 0) return "checkAgain";
  if (checks.some((check) => check.state === "unavailable")) return "chooseAnotherComputer";
  const pending = checks.find((check) => check.state !== "ready");
  return pending ? pending.action ?? "checkAgain" : "continue";
}
