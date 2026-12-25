import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import {
  closeSshServerConsole,
  connectSshServerConsole,
  sendSshServerConsoleInput,
} from "./sshNodes";
import { errorMessage } from "../../platform/errors";

const MAX_OUTPUT = 120_000;
type Output = { sessionId: string; chunk: string };
type Exit = { sessionId: string; exitCode: number | null; failure?: { message: string } };
type Attempt = {
  disposed: boolean;
  sessionId: string | null;
  connected: boolean;
  closed: boolean;
  releases: Array<() => void>;
};

function releaseListeners(attempt: Attempt) {
  for (const release of attempt.releases.splice(0)) release();
}

async function dispose(attempt: Attempt) {
  attempt.disposed = true;
  attempt.connected = false;
  releaseListeners(attempt);
  if (attempt.sessionId && !attempt.closed) {
    attempt.closed = true;
    await closeSshServerConsole(attempt.sessionId);
  }
}

function message(error: unknown) {
  return errorMessage(error, String(error));
}

export function useSshServerConsole(native: boolean, nodeId?: string, serverId?: string) {
  const [output, setOutput] = useState("");
  const [connected, setConnected] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | undefined>();
  const [connecting, setConnecting] = useState(false);
  const [sending, setSending] = useState(false);
  const [delivered, setDelivered] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<Attempt | null>(null);
  const mounted = useRef(false);
  const connectingRef = useRef(false);
  const sendingRef = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const attempt = current.current;
      current.current = null;
      if (attempt) void dispose(attempt).catch(() => undefined);
    };
  }, [native, nodeId, serverId]);

  async function connect() {
    if (!native || !nodeId || !serverId || connectingRef.current) return;
    connectingRef.current = true;
    setConnecting(true);
    setError(null);
    setConnected(false);
    setSending(false);
    setDelivered(false);
    sendingRef.current = false;
    const previous = current.current;
    const attempt: Attempt = { disposed: false, sessionId: null, connected: false, closed: false, releases: [] };
    current.current = attempt;
    const active = () => mounted.current && !attempt.disposed && current.current === attempt;
    // The session id is returned after native readers may already have emitted.
    // Keep a bounded startup buffer, then replay only the returned session.
    let buffered: Output[] = [];
    let bufferedChars = 0;
    const exits = new Map<string, Exit>();
    const exited = (exit: Exit) => {
      if (exit.failure) setError(exit.failure.message);
      attempt.connected = false;
      setConnected(false);
      releaseListeners(attempt);
    };
    const append = (chunk: string) => setOutput((value) => `${value}${chunk}`.slice(-MAX_OUTPUT));
    const register = async <T,>(name: string, callback: (payload: T) => void) => {
      const release = await listen<T>(name, (event) => {
        if (active()) callback(event.payload);
      });
      if (!active()) release();
      else attempt.releases.push(release);
    };
    try {
      if (previous) await dispose(previous);
      if (!active()) return;
      await register<Output>("alphagsm-console-output", (payload) => {
        if (attempt.sessionId) {
          if (attempt.sessionId === payload.sessionId) append(payload.chunk);
        } else {
          const chunk = payload.chunk.slice(-MAX_OUTPUT);
          buffered.push({ ...payload, chunk });
          bufferedChars += chunk.length;
          while (buffered.length > 256 || bufferedChars > MAX_OUTPUT) {
            bufferedChars -= buffered.shift()!.chunk.length;
          }
        }
      });
      if (!active()) return;
      await register<Exit>("alphagsm-console-exit", (payload) => {
        if (attempt.sessionId) {
          if (attempt.sessionId === payload.sessionId) exited(payload);
        } else {
          exits.set(payload.sessionId, payload);
          if (exits.size > 32) exits.delete(exits.keys().next().value!);
        }
      });
      if (!active()) return;
      const launch = await connectSshServerConsole(nodeId, serverId);
      attempt.sessionId = launch.sessionId;
      if (!active()) {
        await dispose(attempt);
        return;
      }
      if (!launch.launched) throw new Error("SSH console did not start.");
      setSessionId(launch.sessionId);
      setPreview(launch.commandPreview);
      setOutput(buffered.filter((event) => event.sessionId === launch.sessionId).map((event) => event.chunk).join(""));
      buffered = [];
      const early = exits.get(launch.sessionId);
      if (early?.failure) setError(early.failure.message);
      attempt.connected = !early;
      setConnected(attempt.connected);
      if (!attempt.connected) releaseListeners(attempt);
    } catch (failure) {
      if (active()) setError(message(failure));
      await dispose(attempt).catch(() => undefined);
    } finally {
      connectingRef.current = false;
      if (active()) setConnecting(false);
      // Errors dispose the attempt, but still need to release the visible busy state.
      else if (mounted.current && current.current === attempt) setConnecting(false);
    }
  }

  async function disconnect() {
    const attempt = current.current;
    setConnected(false);
    setSending(false);
    setDelivered(false);
    sendingRef.current = false;
    if (attempt) {
      try { await dispose(attempt); }
      catch (failure) {
        if (mounted.current && current.current === attempt) setError(message(failure));
      }
    }
  }

  async function send(line: string): Promise<boolean> {
    const attempt = current.current;
    if (!native || !attempt?.sessionId || !attempt.connected || attempt.disposed || sendingRef.current || !line.length) return false;
    sendingRef.current = true;
    setSending(true);
    setDelivered(false);
    setError(null);
    try {
      await sendSshServerConsoleInput(attempt.sessionId, line);
      if (!mounted.current || attempt.disposed || current.current !== attempt) return false;
      setDelivered(true);
      return true;
    } catch (failure) {
      if (mounted.current && !attempt.disposed && current.current === attempt) setError(message(failure));
      return false;
    } finally {
      if (mounted.current && !attempt.disposed && current.current === attempt) {
        sendingRef.current = false;
        setSending(false);
      }
    }
  }

  return { output, connected, sessionId, preview, connecting, sending, delivered, error, connect, disconnect, send };
}
