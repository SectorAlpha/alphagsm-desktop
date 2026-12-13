import { useCallback, useEffect, useRef, useState } from "react";
import type { SshNode, SshNodeServer } from "../../domain/models";
import { isTauriRuntime } from "../../platform/runtime";
import { useScreenshotScenario } from "../demo/scenarios";
import { useSharedJobs } from "../jobs/useJobStream";
import { listSshNodes, listSshNodeServers } from "./sshNodes";

export type SshFleetNodeInventory = {
  servers: SshNodeServer[];
  loading: boolean;
  error: string | null;
};

export type SshFleetState = {
  available: boolean;
  nodes: SshNode[];
  inventoryByNode: Record<string, SshFleetNodeInventory>;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  retryNode: (nodeId: string) => Promise<void>;
};

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message
    : typeof error === "string" && error ? error : "Failed to load SSH server inventory.";
}

export function useSshFleet(): SshFleetState {
  const scenario = useScreenshotScenario();
  const desktop = isTauriRuntime();
  const { jobs } = useSharedJobs();
  const [nodes, setNodes] = useState<SshNode[]>([]);
  const [inventoryByNode, setInventoryByNode] = useState<Record<string, SshFleetNodeInventory>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  const generation = useRef(0);
  const requests = useRef(new Map<string, number>());
  const nodesRef = useRef<SshNode[]>([]);
  const terminalJobs = useRef<Set<string> | null>(null);

  const loadNode = useCallback(async (nodeId: string, currentGeneration: number) => {
    const request = (requests.current.get(nodeId) ?? 0) + 1;
    requests.current.set(nodeId, request);
    const current = () => mounted.current && currentGeneration === generation.current
      && requests.current.get(nodeId) === request && nodesRef.current.some((node) => node.id === nodeId);
    setInventoryByNode((previous) => ({ ...previous, [nodeId]: {
      servers: previous[nodeId]?.servers ?? [], loading: true, error: null,
    } }));
    try {
      const servers = await listSshNodeServers(nodeId);
      if (current()) setInventoryByNode((previous) => ({ ...previous, [nodeId]: { servers, loading: false, error: null } }));
    } catch (failure) {
      if (current()) setInventoryByNode((previous) => ({ ...previous, [nodeId]: {
        servers: previous[nodeId]?.servers ?? [], loading: false, error: errorMessage(failure),
      } }));
    }
  }, []);

  const refresh = useCallback(async () => {
    if (scenario || !desktop || !mounted.current) return;
    const currentGeneration = ++generation.current;
    const current = () => mounted.current && currentGeneration === generation.current;
    setLoading(true);
    setError(null);
    // Earlier requests are invalidated now; retries started during this refresh own their own loading state.
    setInventoryByNode((previous) => Object.fromEntries(Object.entries(previous).map(([id, value]) => [id, { ...value, loading: false }])));
    try {
      const nextNodes = await listSshNodes();
      if (!current()) return;
      nodesRef.current = nextNodes;
      setNodes(nextNodes);
      setInventoryByNode((previous) => Object.fromEntries(nextNodes.map((node) => [node.id, {
        servers: previous[node.id]?.servers ?? [], loading: false, error: null,
      }])));
      setLoading(false);
      await Promise.all(nextNodes.map((node) => loadNode(node.id, currentGeneration)));
    } catch (failure) {
      if (current()) {
        setError(errorMessage(failure));
      }
    } finally {
      if (current()) setLoading(false);
    }
  }, [desktop, scenario, loadNode]);

  const retryNode = useCallback(async (nodeId: string) => {
    if (scenario || !desktop || !mounted.current || !nodesRef.current.some((node) => node.id === nodeId)) return;
    await loadNode(nodeId, generation.current);
  }, [desktop, scenario, loadNode]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => { mounted.current = false; generation.current += 1; };
  }, [refresh]);

  useEffect(() => {
    const terminal = jobs.filter((job) => job.status !== "queued" && job.status !== "running");
    const previous = terminalJobs.current;
    terminalJobs.current = new Set(terminal.map((job) => job.id));
    if (!previous || scenario || !desktop) return;
    const changedNodes = new Set(terminal.filter((job) => !previous.has(job.id)
      && (job.command === "create" || job.command === "setup") && job.target?.transport === "ssh")
      .map((job) => job.target?.transport === "ssh" ? job.target.nodeId : ""));
    for (const nodeId of changedNodes) void retryNode(nodeId);
  }, [jobs, scenario, desktop, retryNode]);

  if (scenario) {
    const fixtureNodes = scenario.sshNodes ?? [];
    return {
      available: fixtureNodes.length > 0,
      nodes: fixtureNodes,
      inventoryByNode: Object.fromEntries(fixtureNodes.map((node) => [node.id, {
        servers: scenario.sshServersByNode?.[node.id] ?? [], loading: false,
        error: scenario.sshErrorsByNode?.[node.id] ?? null,
      }])),
      loading: false, error: null, refresh, retryNode,
    };
  }
  if (!desktop) return { available: false, nodes: [], inventoryByNode: {}, loading: false, error: null, refresh, retryNode };
  return {
    available: true, nodes, inventoryByNode,
    loading: loading || Object.values(inventoryByNode).some((inventory) => inventory.loading),
    error, refresh, retryNode,
  };
}
