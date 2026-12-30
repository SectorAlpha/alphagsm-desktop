/**
 * A classified SSH failure from the desktop bridge. Mirrors `SshFailure` in
 * src-tauri/src/alphagsm/ssh_failure.rs; unclassified errors arrive as strings.
 */
export type SshFailureKind =
  | "host-key-unknown"
  | "host-key-changed"
  | "jump-host-key"
  | "jump-host-key-changed"
  | "auth-rejected"
  | "dns-failed"
  | "refused"
  | "unreachable"
  | "timed-out"
  | "still-running"
  | "connection-lost"
  | "client-missing"
  | "remote-command-missing"
  | "remote-path-missing";

export type SshFailureDetails = {
  host?: string;
  port?: number;
  user?: string;
  jump?: string;
  what?: string;
  path?: string;
  command?: string;
  seconds?: number;
};

export class SshNodeError extends Error {
  constructor(
    message: string,
    readonly kind: SshFailureKind,
    readonly details: SshFailureDetails,
  ) {
    super(message);
    this.name = "SshNodeError";
  }
}

/** Turns whatever `invoke` rejected with into an `Error`, keeping any failure kind. */
export function toSshError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }
  if (typeof error === "string" && error.length > 0) {
    return new Error(error);
  }
  if (typeof error === "object" && error !== null) {
    const { kind, message, ...details } = error as { kind?: unknown; message?: unknown };
    if (typeof message === "string" && message.length > 0) {
      return typeof kind === "string"
        ? new SshNodeError(message, kind as SshFailureKind, details as SshFailureDetails)
        : new Error(message);
    }
  }
  return new Error("SSH node request failed.");
}

export function sshFailureKind(error: unknown): SshFailureKind | undefined {
  return error instanceof SshNodeError ? error.kind : undefined;
}
