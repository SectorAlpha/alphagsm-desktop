import { startTransition, useEffect, useState } from "react";
import {
  discoverLocalEnvironment,
  type LocalEnvironmentDetails,
} from "./api";
import { errorMessage } from "../../platform/errors";

export type LocalEnvironmentStatus = "loading" | "ready" | "error";

export type LocalEnvironmentState = {
  status: LocalEnvironmentStatus;
  environment: LocalEnvironmentDetails | null;
  error: string | null;
  /** Pass `true` when the user asks, so the health probes run again. */
  refresh: (probeAgain?: boolean) => Promise<void>;
};

export function useLocalEnvironment(): LocalEnvironmentState {
  const [status, setStatus] = useState<LocalEnvironmentStatus>("loading");
  const [environment, setEnvironment] = useState<LocalEnvironmentDetails | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadEnvironment(probeAgain = false) {
    startTransition(() => {
      setStatus("loading");
      setError(null);
    });

    try {
      const nextEnvironment = await discoverLocalEnvironment(probeAgain);
      startTransition(() => {
        setEnvironment(nextEnvironment);
        setStatus("ready");
      });
    } catch (loadError) {
      const message =
        errorMessage(loadError, "Failed to discover the local AlphaGSM environment.");
      startTransition(() => {
        setError(message);
        setStatus("error");
      });
    }
  }

  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const nextEnvironment = await discoverLocalEnvironment();
        if (!active) {
          return;
        }

        startTransition(() => {
          setEnvironment(nextEnvironment);
          setStatus("ready");
          setError(null);
        });
      } catch (loadError) {
        if (!active) {
          return;
        }

        const message =
          errorMessage(loadError, "Failed to discover the local AlphaGSM environment.");
        startTransition(() => {
          setError(message);
          setStatus("error");
        });
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  return {
    status,
    environment,
    error,
    refresh: loadEnvironment,
  };
}
