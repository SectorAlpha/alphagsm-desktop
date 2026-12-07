import { useEffect, useState } from "react";

import { getRemoteApiBaseUrl, hydrateControllerBaseUrl } from "./remoteApi";
import {
  getRemoteAuthSession,
  hydrateRemoteAuthSession,
  isAlphaPlatformAuthConfigured,
  type RemoteAuthSession,
} from "./remoteAuth";

export type RemoteAccessState = {
  controllerConfigured: boolean;
  remoteAuthAvailable: boolean;
  sessionReady: boolean;
  session: RemoteAuthSession | null;
  enabled: boolean;
};

export function useRemoteAccessState(): RemoteAccessState {
  const remoteAuthAvailable = isAlphaPlatformAuthConfigured();
  const session = getRemoteAuthSession();
  const [sessionReady, setSessionReady] = useState(false);

  useEffect(() => {
    let active = true;
    setSessionReady(false);

    void Promise.all([hydrateControllerBaseUrl(), hydrateRemoteAuthSession()]).finally(() => {
      if (active) {
        setSessionReady(true);
      }
    });

    return () => {
      active = false;
    };
  }, [remoteAuthAvailable]);

  const controllerConfigured = getRemoteApiBaseUrl().length > 0;

  return {
    controllerConfigured,
    remoteAuthAvailable,
    sessionReady,
    session,
    enabled: controllerConfigured && sessionReady && session !== null,
  };
}