import { invoke } from "@tauri-apps/api/core";

import { isTauriRuntime } from "./runtime";

type RemoteTokenPair = {
  access_token: string;
  refresh_token: string;
};

type StoredRemoteAuthSession = {
  accessToken: string;
  refreshToken: string;
};

type SectorAlphaStatus = {
  authenticated: boolean;
  accountName: string | null;
  authBaseUrl: string;
};

export type RemoteAuthSession = StoredRemoteAuthSession & {
  accountName: string | null;
  source: "runtime" | "env";
};

export type AlphaPlatformLoginCredentials = {
  username: string;
  password: string;
};

const REMOTE_AUTH_STORAGE_KEY = "alphagsm.remote-auth-session";
const REFRESH_TIMEOUT_MS = 30_000;
let cachedRemoteAuthSession: RemoteAuthSession | null = null;
let sessionGeneration = 0;

function bumpSessionGeneration(): number {
  sessionGeneration += 1;
  return sessionGeneration;
}

/** Explicit login/session replacement epoch; token refresh keeps this unchanged. */
export function remoteAuthSessionGeneration(): number {
  return sessionGeneration;
}

function normalizeBaseUrl(value: string | undefined): string {
  return (value ?? "").trim().replace(/\/$/, "");
}

function getLocalStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== "undefined") {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }

  return null;
}

async function writeKeyringRemoteAuthSession(session: StoredRemoteAuthSession | null): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }

  await invoke("write_remote_auth_session", { session });
}

function readStoredRemoteAuthSession(): StoredRemoteAuthSession | null {
  const storage = getLocalStorage();
  if (!storage) {
    return null;
  }

  const raw = storage.getItem(REMOTE_AUTH_STORAGE_KEY);
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<StoredRemoteAuthSession>;
    if (
      typeof parsed.accessToken !== "string"
      || !parsed.accessToken
      || typeof parsed.refreshToken !== "string"
      || !parsed.refreshToken
    ) {
      storage.removeItem(REMOTE_AUTH_STORAGE_KEY);
      return null;
    }

    return {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
    };
  } catch {
    storage.removeItem(REMOTE_AUTH_STORAGE_KEY);
    return null;
  }
}

function writeStoredRemoteAuthSession(session: StoredRemoteAuthSession | null): void {
  const storage = getLocalStorage();
  if (!storage) {
    return;
  }

  if (!session) {
    storage.removeItem(REMOTE_AUTH_STORAGE_KEY);
    return;
  }

  storage.setItem(REMOTE_AUTH_STORAGE_KEY, JSON.stringify(session));
}

function readEnvRemoteAuthSession(): StoredRemoteAuthSession | null {
  const accessToken = (
    import.meta.env.VITE_ALPHAGSM_CONTROLLER_ACCESS_TOKEN
    ?? import.meta.env.VITE_ALPHAGSM_CONTROLLER_BEARER_TOKEN
    ?? import.meta.env.VITE_ALPHAGSM_API_BEARER_TOKEN
    ?? ""
  ).trim();
  const refreshToken = (
    import.meta.env.VITE_ALPHAGSM_CONTROLLER_REFRESH_TOKEN
    ?? ""
  ).trim();

  if (!accessToken || !refreshToken) {
    return null;
  }

  return {
    accessToken,
    refreshToken,
  };
}

function toRemoteAuthSession(
  session: StoredRemoteAuthSession,
  source: RemoteAuthSession["source"],
): RemoteAuthSession {
  return {
    ...session,
    accountName: null,
    source,
  };
}

function cacheDesktopAuthStatus(status: SectorAlphaStatus): RemoteAuthSession | null {
  if (!status.authenticated) {
    cacheRemoteAuthSession(null);
    return null;
  }

  // Tokens stay in the OS keyring. An empty pair still counts as signed in.
  return cacheRemoteAuthSession({
    accessToken: "",
    refreshToken: "",
    accountName: status.accountName ?? null,
    source: "runtime",
  });
}

function normalizeTokenPair(tokens: RemoteTokenPair): StoredRemoteAuthSession {
  const accessToken = tokens.access_token.trim();
  const refreshToken = tokens.refresh_token.trim();

  if (!accessToken || !refreshToken) {
    throw new Error("Alpha Platform did not return a usable access and refresh token pair.");
  }

  return {
    accessToken,
    refreshToken,
  };
}

function cacheRemoteAuthSession(session: RemoteAuthSession | null): RemoteAuthSession | null {
  cachedRemoteAuthSession = session;
  return session;
}

function parseErrorDetail(payload: unknown, status: number, fallback: string): string {
  if (payload && typeof payload === "object" && "detail" in payload) {
    const detail = (payload as { detail?: unknown }).detail;
    if (typeof detail === "string" && detail.trim()) {
      return detail;
    }
  }

  return `${fallback} (${status}).`;
}

export class AlphaPlatformError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function alphaPlatformRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const baseUrl = getAlphaPlatformBaseUrl();
  if (!baseUrl) {
    throw new Error("Alpha Platform base URL is not configured for desktop remote auth.");
  }

  const headers = new Headers(init?.headers ?? {});
  headers.set("Accept", "application/json");

  const isFormDataBody = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const isUrlEncodedBody = init?.body instanceof URLSearchParams;
  if (isUrlEncodedBody && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/x-www-form-urlencoded");
  } else if (!isFormDataBody && init?.body && !isUrlEncodedBody && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers,
  });

  if (!response.ok) {
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    throw new AlphaPlatformError(
      parseErrorDetail(payload, response.status, "Alpha Platform auth request failed"),
      response.status,
    );
  }

  return response.json() as Promise<T>;
}

export function getAlphaPlatformBaseUrl(): string {
  return normalizeBaseUrl(import.meta.env.VITE_ALPHA_PLATFORM_BASE_URL);
}

export function isAlphaPlatformAuthConfigured(): boolean {
  // Rust defaults the desktop auth host. The Vite URL is only the browser path.
  return isTauriRuntime() || getAlphaPlatformBaseUrl().length > 0;
}

export function getRemoteAuthSession(): RemoteAuthSession | null {
  if (cachedRemoteAuthSession) {
    return cachedRemoteAuthSession;
  }

  if (isTauriRuntime()) {
    return null;
  }

  const storedSession = readStoredRemoteAuthSession();
  if (storedSession) {
    return cacheRemoteAuthSession(toRemoteAuthSession(storedSession, "runtime"));
  }

  const envSession = readEnvRemoteAuthSession();
  return envSession ? cacheRemoteAuthSession(toRemoteAuthSession(envSession, "env")) : null;
}

export async function hydrateRemoteAuthSession(): Promise<RemoteAuthSession | null> {
  if (isTauriRuntime()) {
    const generation = sessionGeneration;
    const status = await invoke<SectorAlphaStatus>("read_sector_alpha_status");
    if (generation !== sessionGeneration) {
      return getRemoteAuthSession();
    }
    return cacheDesktopAuthStatus(status);
  }

  return getRemoteAuthSession();
}

export function hasRemoteAuthSession(): boolean {
  return getRemoteAuthSession() !== null;
}

export async function setRemoteAuthSession(tokens: RemoteTokenPair): Promise<RemoteAuthSession> {
  const session = normalizeTokenPair(tokens);
  bumpSessionGeneration();
  await writeKeyringRemoteAuthSession(session);
  if (!isTauriRuntime()) {
    writeStoredRemoteAuthSession(session);
  }
  return cacheRemoteAuthSession(toRemoteAuthSession(session, "runtime"))!;
}

export async function clearRemoteAuthSession(): Promise<void> {
  bumpSessionGeneration();
  cacheRemoteAuthSession(null);
  writeStoredRemoteAuthSession(null);
  await writeKeyringRemoteAuthSession(null);
}

export async function loginToAlphaPlatform(
  credentials: AlphaPlatformLoginCredentials,
): Promise<RemoteAuthSession> {
  if (isTauriRuntime()) {
    const generation = bumpSessionGeneration();
    try {
      const status = await invoke<SectorAlphaStatus>("login_sector_alpha", {
        username: credentials.username,
        password: credentials.password,
        authBaseUrl: null,
      });
      bumpSessionGeneration();
      const session = cacheDesktopAuthStatus(status);
      if (!session) {
        throw new Error("Sector Alpha sign-in did not start a session.");
      }
      return session;
    } catch (error) {
      if (sessionGeneration === generation) {
        cacheRemoteAuthSession(null);
      }
      throw error;
    }
  }

  const csrf = await alphaPlatformRequest<{ csrf_token: string }>("/auth/login");
  const formData = new URLSearchParams();
  formData.set("username", credentials.username);
  formData.set("password", credentials.password);

  const tokens = await alphaPlatformRequest<RemoteTokenPair>("/auth/login", {
    method: "POST",
    body: formData,
    headers: {
      "X-CSRFToken": csrf.csrf_token,
    },
  });

  const session = await setRemoteAuthSession(tokens);
  return cacheRemoteAuthSession({
    ...session,
    accountName: credentials.username,
  })!;
}

export async function refreshRemoteAuthSession(): Promise<RemoteAuthSession> {
  if (isTauriRuntime()) {
    if (cachedRemoteAuthSession) {
      return cachedRemoteAuthSession;
    }

    const hydrated = await hydrateRemoteAuthSession();
    if (!hydrated) {
      throw new Error("Remote controller session required. Sign in through Alpha Platform first.");
    }
    return hydrated;
  }

  const session = getRemoteAuthSession() ?? await hydrateRemoteAuthSession();
  if (!session) {
    throw new Error("Remote controller session required. Sign in through Alpha Platform first.");
  }

  const generation = sessionGeneration;
  const tokens = await alphaPlatformRequest<RemoteTokenPair>("/auth/refresh-token", {
    method: "POST",
    headers: {
      "X-REFRESHToken": session.refreshToken,
    },
    signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
  });

  // An old refresh must neither overwrite nor return another login's tokens.
  const current = getRemoteAuthSession();
  if (generation !== sessionGeneration || !current) {
    throw new Error("Remote controller session changed. Try again.");
  }
  // Another refresh within this login may already have rotated the pair.
  if (current.accessToken !== session.accessToken || current.refreshToken !== session.refreshToken) {
    return current;
  }

  // Browser storage and cache are published synchronously after the epoch/pair
  // comparison. Rotation is not an explicit login, so it does not bump the epoch.
  const refreshed = normalizeTokenPair(tokens);
  writeStoredRemoteAuthSession(refreshed);
  return cacheRemoteAuthSession({ ...current, ...refreshed, source: "runtime" })!;
}

export async function logoutRemoteAuthSession(): Promise<void> {
  if (isTauriRuntime()) {
    bumpSessionGeneration();
    await invoke("logout_sector_alpha", { authBaseUrl: null });
    bumpSessionGeneration();
    writeStoredRemoteAuthSession(null);
    cacheRemoteAuthSession(null);
    return;
  }

  const session = getRemoteAuthSession() ?? await hydrateRemoteAuthSession();
  await clearRemoteAuthSession();

  if (!session || !isAlphaPlatformAuthConfigured()) {
    return;
  }

  try {
    await alphaPlatformRequest<{ message: string }>("/auth/logout", {
      method: "POST",
      headers: {
        Authorization: session.accessToken,
        "X-REFRESHToken": session.refreshToken,
      },
    });
  } catch {
    // Keep local sign-out authoritative even if the backend call fails.
  }
}
