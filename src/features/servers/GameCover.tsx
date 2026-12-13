import type { LocalGameModule } from "../local/api";
import { getModuleArtwork, getModuleLogoFallbackText } from "./moduleArtwork";

export function GameCover({ game }: { game: LocalGameModule }) {
  const art = getModuleArtwork(game);
  const photo = art.sourceLabel === "Unsplash";
  return <span className={`games-art games-art-${art.markTheme}`} aria-hidden="true">
    {photo ? <img src={art.src} alt="" loading="lazy" style={{ objectPosition: art.objectPosition }} /> :
      <span className="games-lettermark">{getModuleLogoFallbackText(game)}</span>}
    {art.officialLogoSrc && <span className="games-art-logo"><img src={art.officialLogoSrc} alt="" /></span>}
  </span>;
}
