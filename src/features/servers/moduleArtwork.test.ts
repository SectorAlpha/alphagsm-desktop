import { describe, expect, it } from "vitest";
import placeholder from "../../assets/module-art/server-placeholder-grid.svg";
import tf2Cover from "../../assets/game-art/teamfortress2.svg";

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

  it("keeps distinct artwork for known variants", () => {
    expect(getModuleArtwork({ id: "minecraft.custom", namespace: "minecraft" }))
      .not.toEqual(getModuleArtwork({ id: "minecraft.vanilla", namespace: "minecraft" }));
  });

  it("selects the TF2 background independently of its identifying logo", () => {
    expect(getModuleArtwork({ id: "teamfortress2", namespace: null })).toMatchObject({
      src: tf2Cover,
    });
  });
});
