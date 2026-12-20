import { startTransition, useEffect, useState } from "react";
import {
  discoverLocalEnvironment,
  type LocalEnvironmentDetails,
} from "./api";

export type LocalEnvironmentStatus = "loading" | "ready" | "error";

export type LocalEnvironmentState = {
  status: LocalEnvironmentStatus;
  environment: LocalEnvironmentDetails | null;
  error: string | null;
  refresh: () => Promise<void>;
};

export function useLocalEnvironment(): LocalEnvironmentState {
  const [status, setStatus] = useState<LocalEnvironmentStatus>("loading");
  const [environment, setEnvironment] = useState<LocalEnvironmentDetails | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadEnvironment() {
    startTransition(() => {
      setStatus("loading");
      setError(null);
    });

    try {
      const nextEnvironment = await discoverLocalEnvironment();
      startTransition(() => {
        setEnvironment(nextEnvironment);
        setStatus("ready");
      });
    } catch (loadError) {
      const message =
        loadError instanceof Error
          ? loadError.message
          : "Failed to discover the local AlphaGSM environment.";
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
          loadError instanceof Error
            ? loadError.message
            : "Failed to discover the local AlphaGSM environment.";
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
