import { describe, expect, it } from "vitest";
import type { LocalGameModule } from "../local/api";
import { sortGames } from "./gameCatalog";

function game(id: string, displayName: string): LocalGameModule {
  return { id, displayName, aliases: [], namespace: null, supported: true, disabledReason: null };
}

describe("catalog ordering", () => {
  it("recognises machine module aliases and retains every module without changing the source", () => {
    const games = [game("unknown-z", "Zebra"), game("tf2", "Team Fortress 2"), game("mcserver", "Minecraft"), game("unknown-a", "Alpha")];
    const before = [...games];
    expect(sortGames(games, "popular").map(item => item.id)).toEqual(["mcserver", "tf2", "unknown-a", "unknown-z"]);
    expect(games).toEqual(before);
  });

  it("allows alphabetical ordering including games outside the curated picks", () => {
    const games = [game("mcserver", "Minecraft"), game("unknown-z", "Zebra"), game("unknown-a", "Alpha")];
    expect(sortGames(games, "name").map(item => item.displayName)).toEqual(["Alpha", "Minecraft", "Zebra"]);
  });
});
