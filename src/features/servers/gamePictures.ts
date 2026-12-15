import { useSyncExternalStore } from "react";
import { canonicalArtworkId, getModuleArtwork, type ModuleArtwork } from "./moduleArtwork";
import type { LocalGameModule } from "../local/api";

const KEY = "alphagsm.gamePictures.v1";
const LOGOS = "alphagsm.gameLogos.v1";
const EVENT = "alphagsm:game-pictures";
type Pictures = Record<string, string>;
const valid = (value: unknown): value is string =>
  typeof value === "string" && /^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(value);

function snapshot(key: string): string {
  try { return window.localStorage.getItem(key) ?? ""; } catch { return ""; }
}
function parse(raw: string): Pictures {
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    return Object.fromEntries(Object.entries(data).filter(([, value]) => valid(value)));
  } catch { return {}; }
}
// Share parsed maps across all cards, with a separate cache for each image layer.
function createSnapshot(key: string) {
  let previous: string | undefined;
  let pictures: Pictures = {};
  return () => {
    const raw = snapshot(key);
    if (raw !== previous) { pictures = parse(raw); previous = raw; }
    return pictures;
  };
}
const backgrounds = createSnapshot(KEY);
const logos = createSnapshot(LOGOS);
const empty: Pictures = {};
const serverSnapshot = () => empty;
export function loadGamePictures(): Pictures { return parse(snapshot(KEY)); }
export function resolveGamePicture(id: string, pictures: Pictures): string | undefined {
  return Object.prototype.hasOwnProperty.call(pictures, canonicalArtworkId(id)) ? pictures[canonicalArtworkId(id)] : undefined;
}
export function saveGamePicture(id: string, image: string | null) { save(KEY, id, image); }
export function saveGameLogo(id: string, image: string | null) { save(LOGOS, id, image); }

function save(storageKey: string, id: string, image: string | null): void {
  if (image !== null && (!valid(image) || image.length > 4_000_000)) throw new Error("Choose a PNG, JPEG or WebP image.");
  const next = parse(snapshot(storageKey)), key = canonicalArtworkId(id);
  if (image === null) delete next[key];
  else Object.defineProperty(next, key, { value: image, enumerable: true, configurable: true });
  window.localStorage.setItem(storageKey, JSON.stringify(next));
  window.dispatchEvent(new Event(EVENT));
}
export function subscribeGamePictures(changed: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const storage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === LOGOS || event.key === null) changed();
  };
  window.addEventListener(EVENT, changed);
  window.addEventListener("storage", storage);
  return () => { window.removeEventListener(EVENT, changed); window.removeEventListener("storage", storage); };
}
export function useGameArtwork(module: Pick<LocalGameModule, "id" | "namespace">): ModuleArtwork {
  const pictures = useSyncExternalStore(subscribeGamePictures, backgrounds, serverSnapshot);
  const personalLogos = useSyncExternalStore(subscribeGamePictures, logos, serverSnapshot);
  const base = getModuleArtwork(module);
  const custom = resolveGamePicture(module.id, pictures);
  const logo = resolveGamePicture(module.id, personalLogos);
  return {
    ...base,
    ...(custom && { src: custom, alt: "Your picture for " + base.label + ".", custom: true }),
    personalLogo: Boolean(logo),
    logoSrc: logo ?? base.officialLogoSrc,
    officialLogoLightBackground: !logo && base.officialLogoLightBackground,
  };
}
