import type { RemoteAuthSession } from "../platform/remoteAuth";
import { detectRuntimeSurface } from "../platform/runtime";
import { StatCard } from "./StatCard";

const DEFAULT_AUTH_BASE_URL = "https://auth.sector-alpha.net";

type RemoteSessionStatusGridProps = {
  alphaPlatformBaseUrl: string;
  controllerBaseUrl: string;
  remoteAuthAvailable: boolean;
  sessionReady: boolean;
  session: RemoteAuthSession | null;
};

export function RemoteSessionStatusGrid({
  alphaPlatformBaseUrl,
  controllerBaseUrl,
  remoteAuthAvailable,
  sessionReady,
  session,
}: RemoteSessionStatusGridProps) {
  const alphaPlatformDetail = session
    ? "Sector Alpha sign-in"
    : detectRuntimeSurface() === "browser" && !remoteAuthAvailable
      ? "Set VITE_ALPHA_PLATFORM_BASE_URL"
      : "Ready for Sector Alpha sign-in";

  return (
    <div className="stat-grid">
      <StatCard
        detail={alphaPlatformDetail}
        label="Alpha Platform"
        value={alphaPlatformBaseUrl || DEFAULT_AUTH_BASE_URL}
      />

      <StatCard
        detail={
          controllerBaseUrl
            ? "Remote control plane target set"
            : "Set VITE_ALPHAGSM_CONTROLLER_BASE_URL"
        }
        label="Controller"
        value={controllerBaseUrl || "Not configured"}
      />

      <StatCard
        detail={
          session
            ? session.source === "runtime"
              ? "Desktop session loaded from secure runtime storage"
              : "Using environment bootstrap token pair"
            : "No active Alpha Platform session cached for remote access"
        }
        label="Session state"
        value={session ? "Authenticated" : sessionReady ? "Signed out" : "Loading..."}
      />
    </div>
  );
}