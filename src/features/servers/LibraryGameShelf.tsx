import { MinecraftNotice } from "./MinecraftNotice";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { Link } from "react-router-dom";
import { useGameArtwork } from "./gamePictures";

const shelfGames = [
  { id: "minecraft.vanilla", title: "Minecraft", genre: "Sandbox" },
  { id: "cs2server", title: "Counter-Strike 2", genre: "Tactical shooter" },
  { id: "tf2", title: "Team Fortress 2", genre: "Team shooter" },
  { id: "ark.ascended", title: "ARK", genre: "Survival" },
];

export function LibraryGameShelf() {
  return (
    <section aria-labelledby="explore-games-heading" className="library-shelf">
      <div className="shelf-heading">
        <h2 id="explore-games-heading">Explore games</h2>
        <Link to="/games">Browse all games <ArrowRight size={16} aria-hidden="true" /></Link>
      </div>
      <div className="shelf-games">
        {shelfGames.map(game => <ShelfGame key={game.id} {...game} />)}
      </div>
      <MinecraftNotice ids={shelfGames.map(game => game.id)} />
    </section>
  );
}

function ShelfGame({ id, title, genre }: typeof shelfGames[number]) {
  const art = useGameArtwork({ id, namespace: null });
  return <Link className="shelf-game" to={`/games?${new URLSearchParams({ q: title })}`}>
    <img alt="" src={art.src} style={{ objectPosition: art.objectPosition }} />
    {art.logoSrc && <img className={art.officialLogoLightBackground ? "shelf-logo game-logo-light" : "shelf-logo"} src={art.logoSrc} alt="" />}
    <span className="shelf-game-info"><small>{genre}</small><strong>{title}</strong></span>
    <ArrowUpRight className="shelf-game-arrow" size={19} aria-hidden="true" />
  </Link>;
}
