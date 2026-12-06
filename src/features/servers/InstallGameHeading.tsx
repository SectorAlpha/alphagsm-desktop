import type { LocalGameModule } from "../local/api";
import { GameArtworkCredit } from "./GameArtworkCredit";
import { GameCover } from "./GameCover";
import { getModuleArtwork } from "./moduleArtwork";

export function InstallGameHeading({ game }: { game: LocalGameModule }) {
  const art = getModuleArtwork(game);
  return <header className="install-heading">
    <GameCover game={game} />
    <div className="install-title">
      <h2>{game.displayName}</h2>
      {(art.sourceLabel === "Unsplash" || art.officialLogoSrc) && <details className="games-credits">
        <summary>Artwork credits</summary>
        <GameArtworkCredit artwork={art} />
      </details>}
    </div>
  </header>;
}
