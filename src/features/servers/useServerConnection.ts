import { useEffect, useRef, useState } from "react";
import { inspectLocalServerConnection, type ServerConnectionReport } from "./serverConnection";
import { errorMessage } from "../../platform/errors";
export function useServerConnection(identity: string, serverId: string, enabled: boolean) {
  const generation = useRef(0);
  const target = useRef(identity);
  target.current = identity;
  const [report, setReport] = useState<ServerConnectionReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function check() {
    if (!enabled) return;
    const captured = identity;
    const request = ++generation.current;
    setChecking(true);
    setError(null);
    try { const result = await inspectLocalServerConnection(serverId); if (target.current === captured && generation.current === request) setReport(result); }
    catch (failure) { if (target.current === captured && generation.current === request) { setReport(null); setError(errorMessage(failure, "Connection check failed.")); } }
    finally { if (target.current === captured && generation.current === request) setChecking(false); }
  }
  useEffect(() => { generation.current++; setReport(null); setError(null); setChecking(false); }, [identity, enabled]);
  return { report, checking, error, check };
}
