import artworkCatalog from "../../assets/game-art/catalog.json";
import type { LocalGameModule } from "../local/api";

// An editorial selection for browser browsing. Only a machine's own catalog
// authorizes a download or determines whether a module is supported there.
const titles: [id: string, name: string, aliases?: string[]][] = [
  ["minecraft.vanilla", "Minecraft / Vanilla", ["mc", "vanilla"]],
  ["teamfortress2", "Team Fortress 2", ["tf", "tf2"]],
  ["counterstrike2", "Counter-Strike 2", ["cs2", "cs2server"]],
  ["arksurvivalascended", "ARK: Survival Ascended", ["ark.ascended"]],
  ["rust", "Rust"],
  ["valheim", "Valheim"],
  ["l4d2server", "Left 4 Dead 2", ["l4d2"]],
  ["factorio", "Factorio"],
  ["projectzomboid", "Project Zomboid"],
  ["terraria.vanilla", "Terraria", ["terraria"]],
  ["satisfactory", "Satisfactory"],
  ["palworld", "Palworld"],
];
const listed = new Set(titles.map(([id]) => id));
for (const [id, game] of Object.entries(artworkCatalog.games)) {
  if (!listed.has(id)) titles.push([id, game.title, game.aliases]);
}
export const browserGames: LocalGameModule[] = titles.map(([id, displayName, aliases = []]) => ({
  id, displayName, aliases: [...new Set([...aliases, ...(artworkCatalog.games[id as keyof typeof artworkCatalog.games]?.aliases ?? [])])], namespace: id.includes(".") ? id.split(".")[0] : null,
  supported: false, disabledReason: null,
}));

const knownTitles = new Map<string, LocalGameModule>();
for (const title of browserGames) {
  for (const key of [title.id, ...title.aliases]) knownTitles.set(key, title);
}

export type GameSort = "popular" | "name";

// Curated discovery order, not a live player-count leaderboard. Keep unlisted
// modules discoverable alphabetically and resolve machine IDs through aliases.
const popularPicks = [
  "minecraft.vanilla", "counterstrike2", "rust", "terraria.vanilla", "dayzserver",
  "ark", "arksurvivalascended", "valheim", "palworld", "projectzomboid",
  "sevendaystodie", "l4d2server", "teamfortress2", "satisfactory", "factorio",
  "gmodserver", "arma3server", "unturned", "dstserver", "conanexiles",
];
const popularRanks = new Map(popularPicks.map((id, rank) => [id, rank]));
const gameNames = new Intl.Collator("en", { sensitivity: "base", numeric: true });

export function sortGames(modules: LocalGameModule[], order: GameSort): LocalGameModule[] {
  const rank = (game: LocalGameModule) => {
    const id = knownTitles.get(game.id.toLowerCase())?.id ?? game.id.toLowerCase();
    return popularRanks.get(id) ?? Number.MAX_SAFE_INTEGER;
  };
  return [...modules].sort((a, b) =>
    (order === "popular" ? rank(a) - rank(b) : 0) ||
    gameNames.compare(a.displayName, b.displayName) || gameNames.compare(a.id, b.id));
}

export function presentGame(module: LocalGameModule): LocalGameModule {
  const known = knownTitles.get(module.id.toLowerCase());
  if (!known) return module;
  // Keep a destination's descriptive title or variant name. Replace mechanical
  // labels such as "Teamfortress2" or "L4d2" without changing the install ID.
  const label = module.displayName.trim().toLowerCase();
  const mechanical = !label || [module.id, known.id, ...known.aliases].some((key) => key.toLowerCase() === label);
  return mechanical ? { ...module, displayName: known.displayName } : module;
}

export function filterGames(modules: LocalGameModule[], text: string) {
  const query = text.trim().toLowerCase();
  return modules.filter((game) => {
    const known = knownTitles.get(game.id.toLowerCase());
    const terms = [game.displayName, game.id, game.namespace ?? "", ...game.aliases];
    if (known) terms.push(known.displayName, known.id, ...known.aliases);
    return terms.some((term) => term.toLowerCase().includes(query));
  });
}

export function gameCatalogHref(path: "/games" | "/servers/create", destination: string, scenario?: string, moduleId?: string) {
  const params = new URLSearchParams();
  if (destination.startsWith("ssh:")) {
    params.set("target", "ssh");
    params.set("nodeId", destination.slice(4));
  }
  if (scenario) params.set("scenario", scenario);
  if (moduleId) params.set("module", moduleId);
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}


export function setupForGameHref(scenario?: string, moduleId?: string | null) {
  const params = new URLSearchParams();
  if (scenario) params.set("scenario", scenario);
  if (moduleId) params.set("game", moduleId);
  const search = params.toString();
  return search ? `/setup?${search}` : "/setup";
}
