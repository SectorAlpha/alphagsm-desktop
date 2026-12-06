import { useEffect, useState } from "react";
import type { LocalGameModule } from "../local/api";
import { filterGames } from "./gameCatalog";
import { GameCover } from "./GameCover";
import { GameArtworkCredit } from "./GameArtworkCredit";
import { getModuleArtwork } from "./moduleArtwork";

export function GameModulePicker({ modules, selectedModuleId, searchText, onSelect, disabled }: {
  modules: LocalGameModule[];
  selectedModuleId: string;
  searchText: string;
  onSelect: (id: string) => void;
  disabled: boolean;
}) {
  const [limit, setLimit] = useState(24);
  useEffect(() => setLimit(24), [searchText, modules]);
  const matches = filterGames(modules, searchText);
  const visible = matches.slice(0, limit);
  const selectedGame = modules.find((module) => module.id === selectedModuleId);
  const selectedArt = selectedGame && getModuleArtwork(selectedGame);
  return <>
    {selectedGame && selectedArt && <section className="install-heading" aria-label={`${selectedGame.displayName} banner`}>
      <GameCover game={selectedGame} />
      <div className="install-title">
        <h3>{selectedGame.displayName}</h3>
        <p>{selectedGame.id}</p>
        {(selectedArt.sourceLabel === "Unsplash" || selectedArt.officialLogoSrc) && <details className="games-credits">
          <summary>Artwork credits</summary><GameArtworkCredit artwork={selectedArt} />
        </details>}
      </div>
    </section>}
    <ul className="games-grid" aria-label="Supported game modules">
      {visible.map((game) => <li key={game.id} className="games-card">
        <button type="button" className="games-select" disabled={disabled || !game.supported}
          aria-pressed={selectedModuleId === game.id} onClick={() => onSelect(game.id)}>
          <GameCover game={game} />
          <span className="games-card-body">
            <span className="games-card-title">{game.displayName}</span>
            <span className="games-card-id">{game.id}</span>
            {!game.supported && <span className="games-disabled">{game.disabledReason || "Unavailable on this machine"}</span>}
          </span>
        </button>
      </li>)}
    </ul>
    {matches.length === 0 && <p role="status" className="panel-copy">No games match this search.</p>}
    {limit < matches.length && <button type="button" className="action-button action-button-secondary games-more"
      disabled={disabled} onClick={() => setLimit((current) => current + 24)}>Show more games</button>}
  </>;
}
