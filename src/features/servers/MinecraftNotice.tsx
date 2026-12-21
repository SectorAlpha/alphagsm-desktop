import { canonicalArtworkId } from "./moduleArtwork";

export function MinecraftNotice({ ids }: { ids: (string | null)[] }) {
  if (!ids.some(id => id && canonicalArtworkId(id).startsWith("minecraft."))) return null;
  return <small className="minecraft-notice">AlphaGSM is an unofficial Minecraft tool. Mojang and Microsoft do not sponsor, approve or endorse it.</small>;
}
