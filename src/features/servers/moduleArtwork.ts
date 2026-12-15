import type { LocalGameModule } from "../local/api";
import serverPlaceholderGrid from "../../assets/module-art/server-placeholder-grid.svg";
import catalog from "../../assets/game-art/catalog.json";
import { gameArtworkUrls } from "../../assets/game-art/urls";
import { logoUrls } from "../../assets/game-art/logoUrls";
import logoManifest from "../../assets/module-logos/manifest.json";
import manifest from "../../assets/game-art/manifest.json";

export type ModuleArtwork = {
  src: string;
  custom?: boolean;
  personalLogo?: boolean;
  logoSrc?: string;
  alt: string;
  label: string;
  objectPosition?: string;
  markText: string;
  markTheme: "amber" | "cyan" | "emerald" | "red";
  officialLogoSrc?: string;
  officialLogoLightBackground?: boolean;
  officialLogoSourceLabel?: string;
  officialLogoSourceUrl?: string;
  officialLogoLicenseLabel?: string;
  officialLogoLicenseUrl?: string;
  photographerName: string;
  photographerUrl: string;
  sourceLabel: string;
  sourceUrl: string;
  licenseLabel: string;
  licenseUrl: string;
};

const defaultArtwork: ModuleArtwork = {
  src: serverPlaceholderGrid,
  alt: "Angular placeholder illustration for servers without dedicated artwork.",
  label: "Placeholder Visual",
  objectPosition: "center center",
  markText: "SRV",
  markTheme: "cyan",
  photographerName: "Sector Alpha Design System",
  photographerUrl: "https://sector-alpha.net",
  sourceLabel: "Repository Asset",
  sourceUrl: "https://sector-alpha.net",
  licenseLabel: "First-party asset",
  licenseUrl: "https://sector-alpha.net",
};

export function getModuleLogoFallbackText(module: Pick<LocalGameModule, "id"> & { displayName?: string }) {
  const source = (module.displayName ?? module.id).trim();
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

  return "GM";
}


const byId = new Map<string, ModuleArtwork>();
for (const [id, entry] of Object.entries(manifest)) {
  const artwork: ModuleArtwork = {
    src: gameArtworkUrls[entry.file],
    alt: id.startsWith("minecraft.") && entry.kind === "game" ? "Minecraft gameplay from Xbox México." : entry.kind === "game" ? entry.title + " game artwork." : "Original illustration for " + entry.title + ".",
    label: entry.title,
    objectPosition: "center center",
    markText: getModuleLogoFallbackText({ id, displayName: entry.title }),
    markTheme: "cyan",
    photographerName: entry.creator,
    photographerUrl: entry.source,
    sourceLabel: entry.kind === "game" ? "Game artwork" : "Original artwork",
    sourceUrl: entry.source,
    licenseLabel: entry.license.replace("CC-BY-SA", "CC BY-SA").replace("CC-BY-", "CC BY "),
    licenseUrl: entry.licenseUrl,
  };
  if (!artwork.src) throw new Error("Missing bundled game artwork for " + id);
  byId.set(id, artwork);
}
for (const [id, record] of Object.entries(logoManifest)) {
  const art = byId.get(id);
  const src = logoUrls[record.file];
  if (!art || !src) throw new Error("Missing game or logo for " + id);
  Object.assign(art, {
    officialLogoSrc: src,
    logoSrc: src,
    officialLogoLightBackground: "lightBackground" in record && record.lightBackground,
    officialLogoSourceLabel: record.creator,
    officialLogoSourceUrl: record.source,
    officialLogoLicenseLabel: record.license,
    officialLogoLicenseUrl: "licenseUrl" in record ? record.licenseUrl : undefined,
  });
}
const aliases = new Map<string, string>();
for (const [id, game] of Object.entries(catalog.games)) {
  for (const alias of game.aliases) aliases.set(alias, id);
}

export function canonicalArtworkId(id: string): string {
  const normalized = id.trim().toLowerCase();
  return aliases.get(normalized) ?? normalized;
}
/** Only true aliases share art. A namespace never substitutes a different game. */
export function getModuleArtwork(module: Pick<LocalGameModule, "id" | "namespace">): ModuleArtwork {
  return byId.get(canonicalArtworkId(module.id)) ?? defaultArtwork;
}
