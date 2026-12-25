import { useEffect, useState } from "react";
import type { ScreenshotScenario } from "../demo/scenarios";
import { listLocalGameModules, type LocalGameModule } from "../local/api";
import { presentGame } from "./gameCatalog";
import { listSshGameModules } from "../nodes/sshNodes";
import { errorMessage } from "../../platform/errors";

type Catalog = {
  destination: string;
  state: "idle" | "loading" | "ready" | "error";
  modules: LocalGameModule[];
  error?: string;
};

export function useCreationCatalog({
  destination,
  nodeId,
  hasNode,
  native,
  scenario,
  localReady,
  ssh,
}: {
  destination: string;
  nodeId: string;
  hasNode: boolean;
  native: boolean;
  scenario: ScreenshotScenario | null;
  localReady: boolean;
  ssh: boolean;
}) {
  const [catalog, setCatalog] = useState<Catalog>({
    destination,
    state: "idle",
    modules: [],
  });
  const [attempt, setAttempt] = useState(0);
  const [moduleId, setModuleId] = useState("");
  useEffect(() => {
    let active = true;
    setModuleId("");
    setCatalog({ destination, state: "idle", modules: [] });
    if (scenario) {
      const fixture = ssh
        ? (scenario.sshGameModulesByNode?.[nodeId] ?? [])
        : scenario.gameModules;
      setCatalog({ destination, state: "ready", modules: fixture.map(presentGame) });
      if (!ssh) setModuleId(fixture.find((entry) => entry.supported)?.id ?? "");
      return;
    }
    if (!native || (ssh ? !hasNode : !localReady)) return;
    setCatalog({ destination, state: "loading", modules: [] });
    void (ssh ? listSshGameModules(nodeId) : listLocalGameModules())
      .then((loaded) => {
        if (!active) return;
        setCatalog({ destination, state: "ready", modules: loaded.map(presentGame) });
        if (!ssh)
          setModuleId(loaded.find((entry) => entry.supported)?.id ?? "");
      })
      .catch((failure: unknown) => {
        if (active)
          setCatalog({
            destination,
            state: "error",
            modules: [],
            error: errorMessage(failure, String(failure)),
          });
      });
    return () => {
      active = false;
    };
  }, [destination, nodeId, hasNode, native, scenario, localReady, ssh, attempt]);
  return {
    catalog: catalog.destination === destination ? catalog : { destination, state: "idle" as const, modules: [] },
    retry: () => setAttempt((value) => value + 1),
    modules: catalog.destination === destination ? catalog.modules : [],
    moduleId,
    setModuleId,
    ready: catalog.destination === destination && catalog.state === "ready",
  };
}
