import type { LocalGameModule } from "../local/api";
import { getModuleArtwork, type ModuleArtwork } from "./moduleArtwork";

export type ServerBannerStyle = "default" | "teal" | "amber" | "slate" | "crimson";
export type ServerBannerOverride =
  | { kind: "preset"; style: ServerBannerStyle }
  | { kind: "custom"; imageDataUrl: string; fileName: string | null };
export type ServerBannerOverrides = Record<string, ServerBannerOverride>;

export const SERVER_BANNER_OVERRIDE_STORAGE_KEY = "alphagsm.serverFleet.bannerOverrides";
const SERVER_BANNER_OVERRIDES_CHANGED_EVENT = "alphagsm:server-banner-overrides-changed";
export const SERVER_BANNER_MAX_WIDTH = 1600;
export const SERVER_BANNER_MAX_HEIGHT = 900;
export const SERVER_BANNER_JPEG_QUALITY = 0.82;

export type ServerVisualOption = {
  value: ServerBannerStyle;
  label: string;
};

export const serverBannerStyleOptions: ServerVisualOption[] = [
  { value: "default", label: "Default art" },
  { value: "teal", label: "Teal gradient" },
  { value: "amber", label: "Amber gradient" },
  { value: "slate", label: "Slate gradient" },
  { value: "crimson", label: "Crimson gradient" },
];

export type ServerVisualSummary = {
  module: Pick<LocalGameModule, "id" | "namespace">;
  artwork: ModuleArtwork;
  logoFallbackText: string;
};

export function getServerLogoFallbackText(server: { id: string; name?: string }) {
  const source = (server.name ?? server.id).trim();
  const segments = source
    .split(/[^a-zA-Z0-9]+/)
    .map((segment) => segment.trim())
    .filter(Boolean);

  if (segments.length >= 2) {
    return `${segments[0][0]}${segments[1][0]}`.toUpperCase();
  }

  if (segments.length === 1) {
    return segments[0].slice(0, 2).toUpperCase();
  }

  return "SV";
}

function isServerBannerStyle(value: unknown): value is ServerBannerStyle {
  return value === "default" || value === "teal" || value === "amber" || value === "slate" || value === "crimson";
}

export function getScaledBannerDimensions(width: number, height: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return {
      width: SERVER_BANNER_MAX_WIDTH,
      height: Math.round(SERVER_BANNER_MAX_WIDTH * 0.5625),
    };
  }

  if (width <= SERVER_BANNER_MAX_WIDTH && height <= SERVER_BANNER_MAX_HEIGHT) {
    return { width: Math.round(width), height: Math.round(height) };
  }

  const scale = Math.min(SERVER_BANNER_MAX_WIDTH / width, SERVER_BANNER_MAX_HEIGHT / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

async function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
        return;
      }

      reject(new Error("Banner image could not be read."));
    };
    reader.onerror = () => reject(reader.error ?? new Error("Banner image could not be read."));
    reader.readAsDataURL(file);
  });
}

async function loadImageElement(imageDataUrl: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Banner image could not be decoded."));
    image.src = imageDataUrl;
  });
}

export async function optimizeBannerImageFile(file: File, kind: "picture" | "logo" = "picture"): Promise<string> {
  const imageDataUrl = await readFileAsDataUrl(file);
  const image = await loadImageElement(imageDataUrl);
  const { width, height } = getScaledBannerDimensions(
    image.naturalWidth || image.width,
    image.naturalHeight || image.height,
  );
  const canvas = document.createElement("canvas");
  const scale = kind === "logo" ? Math.min(1, 600 / width, 240 / height) : 1;
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));

  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Banner image could not be processed.");
  }

  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  if (kind === "logo") return canvas.toDataURL("image/png");
  return canvas.toDataURL("image/jpeg", SERVER_BANNER_JPEG_QUALITY);
}

export function normalizeServerBannerOverrides(raw: unknown): ServerBannerOverrides {
  if (!raw || typeof raw !== "object") {
    return {};
  }

  const entries = Object.entries(raw).reduce<Array<[string, ServerBannerOverride]>>(
    (result, [serverId, value]) => {
      if (typeof value === "string" && isServerBannerStyle(value)) {
        result.push([serverId, { kind: "preset", style: value }]);
        return result;
      }

      if (!value || typeof value !== "object") {
        return result;
      }

      const candidate = value as Record<string, unknown>;
      if (candidate.kind === "preset" && isServerBannerStyle(candidate.style)) {
        result.push([serverId, { kind: "preset", style: candidate.style }]);
        return result;
      }

      if (
        candidate.kind === "custom" &&
        typeof candidate.imageDataUrl === "string" &&
        candidate.imageDataUrl.startsWith("data:image/")
      ) {
        result.push([
          serverId,
          {
            kind: "custom",
            imageDataUrl: candidate.imageDataUrl,
            fileName: typeof candidate.fileName === "string" ? candidate.fileName : null,
          },
        ]);
      }

      return result;
    },
    [],
  );

  return Object.fromEntries(entries);
}

export function loadServerBannerOverrides(): ServerBannerOverrides {
  if (typeof window === "undefined") {
    return {};
  }

  try {
    const stored = window.localStorage.getItem(SERVER_BANNER_OVERRIDE_STORAGE_KEY);
    if (!stored) {
      return {};
    }

    return normalizeServerBannerOverrides(JSON.parse(stored));
  } catch {
    window.localStorage.removeItem(SERVER_BANNER_OVERRIDE_STORAGE_KEY);
    return {};
  }
}

export function persistServerBannerOverrides(overrides: ServerBannerOverrides) {
  if (typeof window === "undefined") {
    return;
  }

  window.localStorage.setItem(
    SERVER_BANNER_OVERRIDE_STORAGE_KEY,
    JSON.stringify(overrides),
  );
  window.dispatchEvent(new Event(SERVER_BANNER_OVERRIDES_CHANGED_EVENT));
}

/** Change one banner without replacing preferences saved by another view. */
export function updateServerBannerOverride(serverId: string, override: ServerBannerOverride): void {
  persistServerBannerOverrides({ ...loadServerBannerOverrides(), [serverId]: override });
}

/** Observe successful writes here and local-storage changes from other browser contexts. */
export function subscribeServerBannerOverrides(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if ((event.key === SERVER_BANNER_OVERRIDE_STORAGE_KEY || event.key === null)
      && event.storageArea === window.localStorage) onChange();
  };
  window.addEventListener(SERVER_BANNER_OVERRIDES_CHANGED_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(SERVER_BANNER_OVERRIDES_CHANGED_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function resolveServerVisualSummary(server: { id: string; name?: string; moduleId?: string | null }): ServerVisualSummary {
  const descriptor = `${server.id} ${server.name ?? ""}`.toLowerCase();

  let module: Pick<LocalGameModule, "id" | "namespace">;
  if (server.moduleId !== undefined) {
    module = { id: server.moduleId ?? "", namespace: server.moduleId?.split(".")[0] ?? null };
  } else if (descriptor.includes("team fortress") || descriptor.includes("tf2")) {
    module = { id: "tf2", namespace: null };
  } else if (descriptor.includes("counter-strike") || descriptor.includes("cs2")) {
    module = { id: "cs2server", namespace: null };
  } else if (descriptor.includes("fabric")) {
    module = { id: "minecraft.fabric", namespace: "minecraft" };
  } else if (descriptor.includes("minecraft") || descriptor.includes(" mc")) {
    module = { id: "minecraft.vanilla", namespace: "minecraft" };
  } else if (descriptor.includes("ark")) {
    module = { id: "ark.ascended", namespace: "ark" };
  } else {
    module = { id: "operations.default", namespace: null };
  }

  return {
    module,
    artwork: getModuleArtwork(module),
    logoFallbackText: getServerLogoFallbackText(server),
  };
}
