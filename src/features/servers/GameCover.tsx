import type { LocalGameModule } from "../local/api";
import { useGameArtwork } from "./gamePictures";
import { getModuleLogoFallbackText } from "./moduleArtwork";

export function GameCover({ game, showTitle = false }: { game: LocalGameModule; showTitle?: boolean }) {
  const art = useGameArtwork(game);
  const photo = Boolean(art.src);
  return <span className={`games-art games-art-${art.markTheme}`} aria-hidden="true">
    {photo ? <img src={art.src} alt="" loading="lazy" style={{ objectPosition: art.objectPosition }} /> :
      <span className="games-lettermark">{getModuleLogoFallbackText(game)}</span>}
    {art.logoSrc ? <span className={art.officialLogoLightBackground ? "games-art-logo games-art-logo-light" : "games-art-logo"}><img src={art.logoSrc} alt="" /></span>
      : showTitle && <span className="game-title-mark">{game.displayName}</span>}
  </span>;
}
