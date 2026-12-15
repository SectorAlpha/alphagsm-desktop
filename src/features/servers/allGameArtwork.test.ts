import { describe, expect, it } from "vitest";
import logoManifest from "../../assets/module-logos/manifest.json";
import catalog from "../../assets/game-art/catalog.json";
import { getModuleArtwork } from "./moduleArtwork";

describe("artwork for the complete game catalog", () => {
  const entries = Object.entries(catalog.games);
  it("gives every canonical module a distinct offline default", () => {
    expect(entries.length).toBeGreaterThanOrEqual(248);
    const sources = entries.map(([id]) => getModuleArtwork({ id, namespace: id.split(".")[0] }).src);
    expect(new Set(sources).size).toBe(entries.length);
    for (const src of sources) expect(src).not.toMatch(/^https?:/);
  });
  it("resolves only genuine aliases to their canonical artwork", () => {
    for (const [id, entry] of entries) {
      for (const alias of entry.aliases) {
        expect(getModuleArtwork({ id: alias, namespace: null }), alias)
          .toEqual(getModuleArtwork({ id, namespace: null }));
      }
    }
  });
  it("does not assign another game's picture to unknown variants", () => {
    const unknown = getModuleArtwork({ id: "minecraft.unknown", namespace: "minecraft" });
    expect(unknown.src).not.toBe(getModuleArtwork({ id: "minecraft.vanilla", namespace: "minecraft" }).src);
  });
  it("includes reusable terms and creator credits for every default", () => {
    for (const [id] of entries) {
      const art = getModuleArtwork({ id, namespace: null });
      expect(art.photographerName, id).toBeTruthy();
      expect(art.licenseLabel, id).toMatch(/GPL|CC0|CC BY/);
      expect(art.sourceUrl, id).toMatch(/^https:/);
      if (Object.prototype.hasOwnProperty.call(logoManifest, id)) { expect(art.officialLogoSrc, id).toBeTruthy(); expect(art.officialLogoSourceUrl, id).toBeTruthy(); }
      else expect(art.officialLogoSrc, id).toBeUndefined();
    }
  });
});

describe("game identity stays independent of the background", () => {
  it("keeps the TF2 logo with its own art and its aliases", () => {
    const game = getModuleArtwork({ id: "teamfortress2", namespace: null });
    expect(game.officialLogoSrc).toBeTruthy();
    expect(game.officialLogoSourceUrl).toContain("Team-Fortress-2-logo");
    expect(getModuleArtwork({ id: "tf2", namespace: null }).officialLogoSrc).toBe(game.officialLogoSrc);
    const classic = getModuleArtwork({ id: "csserver", namespace: null });
    expect(classic.officialLogoSrc).toBeTruthy();
    expect(classic.officialLogoSrc).not.toBe(getModuleArtwork({ id: "cs2", namespace: null }).officialLogoSrc);
    for (const id of ["tfcserver", "tf2cserver", "cssserver"]) {
      expect(getModuleArtwork({ id, namespace: null }).officialLogoSrc).toBeUndefined();
    }
  });
});
