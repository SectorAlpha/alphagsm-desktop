import type { LocalGameModule } from "../local/api";
import { GameArtworkCredit } from "./GameArtworkCredit";
import { GameCover } from "./GameCover";
import { useGameArtwork } from "./gamePictures";
import { GamePictureControls } from "./GamePictureControls";

export function InstallGameHeading({ game }: { game: LocalGameModule }) {
  const art = useGameArtwork(game);
  return <header className="install-heading">
    <GameCover game={game} showTitle />
    <div className="install-title">
      <h2>{game.displayName}</h2>
      <GamePictureControls id={game.id} title={game.displayName} />
      {(Boolean(art.src)) && <details className="games-credits">
        <summary>Artwork credits</summary>
        <GameArtworkCredit artwork={art} />
      </details>}
    </div>
  </header>;
}
