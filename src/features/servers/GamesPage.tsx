import { MinecraftNotice } from "./MinecraftNotice";
import { streamingJobRegistry } from "../jobs/streamingJobRegistry";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { canDownloadLocally, hasLocalCatalog, needsLocalDocker } from "../local/downloadReadiness";
import type { LocalGameModule } from "../local/api";
import { isTauriRuntime } from "../../platform/runtime";
import { CatalogDestination, DestinationSelect, type CatalogPageProps } from "./CatalogDestination";
import { browserGames, filterGames, gameCatalogHref, setupForGameHref, sortGames, type GameSort } from "./gameCatalog";
import { GuidedSetupSteps } from "../setup/GuidedSetupSteps";
import { allocateInstanceId, readSetupDraft, shouldResumeSetupDraft, saveSetupDraft } from "../setup/setupDraft";
import { GameCover } from "./GameCover";
import { ArtworkNotices } from "./ArtworkNotices";
import { GameArtworkCredit } from "./GameArtworkCredit";
import { useGameArtwork } from "./gamePictures";
import { getModuleArtwork } from "./moduleArtwork";
import { useCreationCatalog } from "./useCreationCatalog";
import "./games.css";

export function GamesPage() {
  return <CatalogDestination page={Catalog} />;
}

function Catalog({ destination, onDestination, fleet, scenario, local }: CatalogPageProps) {
  const [params, setParams] = useSearchParams();
  const search = params.get("q") ?? "";
  const order: GameSort = params.get("sort") === "name" ? "name" : "popular";
  const [more, setMore] = useState({ key: "", count: 24 });
  const key = JSON.stringify([search, destination, order]);
  const limit = more.key === key ? more.count : 24;
  const native = isTauriRuntime() && !scenario;
  const browser = !native && !scenario;
  const ssh = destination.startsWith("ssh:");
  const nodeId = ssh ? destination.slice(4) : "";
  const node = fleet.nodes.find((entry) => entry.id === nodeId);
  const localReady = local?.status === "ready" && hasLocalCatalog(local.environment);
  const missingDocker = !ssh && localReady && needsLocalDocker(local?.environment);
  const needsSetup = !browser && !ssh && local?.status !== "loading" && !canDownloadLocally(local?.environment);
  const { catalog, modules, ready, retry } = useCreationCatalog({
    destination, nodeId, hasNode: Boolean(node), native, scenario, localReady, ssh,
  });
  const localUnavailable = !browser && !ssh && local?.status !== "loading" && !localReady;
  const browseOnly = browser || localUnavailable;
  const games = browseOnly ? browserGames : modules;
  const matches = sortGames(filterGames(games, search), order);
  const visible = matches.slice(0, limit);
  const credited = visible.filter((game) => {
    const art = getModuleArtwork(game);
    return Boolean(art.src);
  });
  const machine = ssh ? node?.name : "this computer";
  const missingMachine = !browser && ssh && !node;
  const inventoryError = node && fleet.inventoryByNode[node.id]?.error;
  const visibleCatalog = browseOnly || (ready && !missingMachine);
  const loading = !browser && (catalog.state === "loading" || local?.status === "loading" || (missingMachine && fleet.loading));
  const searchGames = (text: string) => {
    const next = new URLSearchParams(params);
    if (text) next.set("q", text); else next.delete("q");
    setParams(next, { replace: true });
  };

  function rememberGame(game: LocalGameModule) {
    if (!native) return;
    const current = readSetupDraft(destination);
    const previous = streamingJobRegistry.getSnapshot().jobs.find((job) => job.id === current?.operationId);
    if (current?.moduleId === game.id && shouldResumeSetupDraft(current, previous?.status)) return;
    const registered = ssh ? fleet.inventoryByNode[nodeId]?.servers.map((entry) => entry.serverId) : local?.environment?.servers.map((entry) => entry.id);
    saveSetupDraft({ destination, moduleId: game.id, desiredName: "", instanceId: allocateInstanceId(game.id, registered), step: needsSetup ? "prepare" : "download" });
  }
  return (
    <section className="games-page">
      {!browser && <GuidedSetupSteps current="choose" />}
      <header className="games-header">
        <div>
          <h2>Browse games</h2>
          <p>{browser
            ? "Browse-only catalog. Open alphagsm-desktop to download a server to this computer or a connected machine."
            : "Choose a game, then pick a name for your server."}</p>
        </div>
      </header>
      <div className="games-tools">
        <label className="games-search">
          <span>Search games</span>
          <input type="search" value={search} placeholder="Find a game by name"
            onChange={(event) => searchGames(event.target.value)} />
        </label>
        <label className="games-sort">
          <span>Sort games</span>
          <select value={order} onChange={(event) => {
            const next = new URLSearchParams(params);
            if (event.target.value === "name") next.set("sort", "name"); else next.delete("sort");
            setParams(next, { replace: true });
          }}>
            <option value="popular">Popular picks</option>
            <option value="name">Name (A–Z)</option>
          </select>
        </label>
        {!browser && <DestinationSelect destination={destination} onDestination={onDestination} fleet={fleet} />}
      </div>
      {order === "popular" && <p className="games-order-note">Popular picks are curated. Other games follow in A–Z order.</p>}
      {loading && <p role="status">Loading available games…</p>}
      {missingMachine && !fleet.loading && <p role="alert" className="status-banner status-banner-error">
        This SSH machine is unavailable. Choose another destination.
      </p>}
      {fleet.error && <p role="alert" className="status-banner status-banner-error">
        {fleet.error} <button type="button" className="games-inline-button" onClick={() => void fleet.refresh()}>Retry machines</button>
      </p>}
      {(localUnavailable || missingDocker) && <div className="games-empty">
        <h3>Get ready to host a game</h3>
        <p>{local?.error || (missingDocker ? "This computer uses Docker. Set it up before downloading a game server." : "Explore the featured games below or set up this computer to see its full catalog.")}</p>
        <Link className="action-button" to={setupForGameHref(scenario?.name)}>Set up this computer</Link>
      </div>}
      {catalog.error && <p role="alert" className="status-banner status-banner-error">
        {catalog.error} <button type="button" className="games-inline-button" onClick={retry}>Retry catalog</button>
      </p>}
      {inventoryError && !catalog.error && <p role="alert" className="status-banner status-banner-error">
        {inventoryError} <button className="games-inline-button" type="button" disabled={!native} onClick={() => void fleet.retryNode(nodeId)}>Retry connection</button>
      </p>}
      {visibleCatalog && <>
        <div className="games-results-heading">
          <h3>{search.trim() ? "Search results" : browseOnly ? "Featured games" : "Available games"}</h3>
          <span role="status">{matches.length} {matches.length === 1 ? "game" : "games"}</span>
        </div>
        {visible.length > 0 ? (
          <ul className="games-grid">
            {visible.map((game) => (
              <GameCard key={game.id} game={game} browseOnly={browseOnly} action={needsSetup ? "Set up to download" : browser ? "View game" : "Review installation"}
                onChoose={() => rememberGame(game)} href={needsSetup ? setupForGameHref(scenario?.name, game.id) : gameCatalogHref("/servers/create", destination, scenario?.name, game.id)} />
            ))}
          </ul>
        ) : (
          <div className="games-empty">
            <h3>{search ? "No matching games" : "No games available"}</h3>
            <p>{search ? "Try another title or clear your search." : `The catalog for ${machine} contains no games.`}</p>
            {search && <button type="button" className="action-button action-button-secondary" onClick={() => searchGames("")}>Clear search</button>}
          </div>
        )}
        {visible.length < matches.length && <button className="action-button action-button-secondary games-more"
          onClick={() => setMore({ key, count: limit + 24 })}>Show more games</button>}
        <MinecraftNotice ids={visible.map(game => game.id)} />
        {credited.length > 0 && <details className="games-credits">
          <summary>Artwork credits</summary>
          <ul>{credited.map((game) => <li key={game.id}><strong>{game.displayName}</strong> · <CatalogArtworkCredit game={game} /></li>)}</ul>
        </details>}
      </>}
    <ArtworkNotices />
</section>
  );
}

function GameCard({ game, browseOnly, href, action, onChoose }: { game: LocalGameModule; browseOnly: boolean; href: string; action: string; onChoose: () => void }) {
  const selectable = browseOnly || game.supported;
  const content = <>
    <GameCover game={game} />
    <span className="games-card-body">
      <span className="games-card-title">{game.displayName}</span>
      {selectable && <span className="games-card-id">{action}</span>}
      {selectable ? <span aria-hidden="true" className="games-arrow">→</span> :
        <span className="games-disabled">{game.disabledReason || "Unavailable on this machine"}</span>}
    </span>
  </>;
  return <li className={selectable ? "games-card" : "games-card games-card-disabled"}>
    {selectable ? <Link aria-label={game.displayName} to={href} onClick={onChoose}>{content}</Link> : <div>{content}</div>}
  </li>;
}

function CatalogArtworkCredit({ game }: { game: LocalGameModule }) {
  return <GameArtworkCredit artwork={useGameArtwork(game)} />;
}
