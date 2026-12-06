import type { LocalEnvironmentDetails } from "./api";

type LocalHost = Pick<LocalEnvironmentDetails, "supported" | "alphagsmInstalled" | "runtimeBackend" | "dockerAvailable">;

export function hasLocalCatalog(environment?: LocalHost | null): boolean {
  return Boolean(environment?.supported && environment.alphagsmInstalled);
}

export function needsLocalDocker(environment?: LocalHost | null): boolean {
  return environment?.runtimeBackend === "docker" && !environment.dockerAvailable;
}

export function canDownloadLocally(environment?: LocalHost | null): boolean {
  return hasLocalCatalog(environment) && !needsLocalDocker(environment);
}
