const MAX_LENGTH = 600;

/**
 * The reason carried by a thrown value, or `fallback` when it has none. Tauri's
 * `invoke` rejects with a plain string for `Err(String)`, not an `Error`.
 */
export function errorMessage(error: unknown, fallback: string): string {
  const raw = typeof error === "string" ? error : (error as { message?: unknown } | null | undefined)?.message;
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return fallback;
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1)}…` : text;
}
