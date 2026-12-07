import { describe, expect, it } from "vitest";
import placeholder from "../../assets/module-art/server-placeholder-grid.svg";
import tf2Cover from "../../assets/module-art/tf2-industrial-trainyard.jpg";
import tf2Logo from "../../assets/module-logos/tf2-logo.png";
import { getModuleArtwork } from "./moduleArtwork";

describe("module artwork lookup", () => {
  it.each(["constructor", "__proto__", "toString"])("uses placeholder artwork for unknown module %s", (id) => {
    const artwork = getModuleArtwork({ id, namespace: null });
    expect(artwork.sourceLabel).toBe("Repository Asset");
    expect(artwork.markText).toBe("SRV");
    expect(artwork.src === placeholder).toBe(true);
  });

  it.each(["constructor", "__proto__", "toString"])("uses placeholder artwork for unknown namespace %s", (namespace) => {
    const artwork = getModuleArtwork({ id: "unknown.custom", namespace });
    expect(artwork.sourceLabel).toBe("Repository Asset");
    expect(artwork.markText).toBe("SRV");
    expect(artwork.src === placeholder).toBe(true);
  });

  it("keeps existing artwork for a known namespace", () => {
    expect(getModuleArtwork({ id: "minecraft.custom", namespace: "minecraft" }))
      .toEqual(getModuleArtwork({ id: "minecraft.vanilla", namespace: "minecraft" }));
  });

  it("selects the existing TF2 cover and official logo for the native canonical ID", () => {
    expect(getModuleArtwork({ id: "teamfortress2", namespace: null })).toMatchObject({
      src: tf2Cover, officialLogoSrc: tf2Logo,
    });
  });
});
