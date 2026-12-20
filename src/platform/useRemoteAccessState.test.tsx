import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hydrateControllerBaseUrl } from "./remoteApi";
import { hydrateRemoteAuthSession } from "./remoteAuth";
import { useRemoteAccessState } from "./useRemoteAccessState";

afterEach(cleanup);

const readySamples = vi.hoisted(() => [] as boolean[]);

const remoteAccessFixture = vi.hoisted(() => ({
  alphaPlatformConfigured: true,
  controllerBaseUrl: "https://controller.example",
  session: null as {
    accessToken: string;
    refreshToken: string;
    source: "runtime" | "env";
  } | null,
  hydratedSession: null as {
    accessToken: string;
    refreshToken: string;
    source: "runtime" | "env";
  } | null,
}));

vi.mock("./remoteApi", () => ({
  getRemoteApiBaseUrl: () => remoteAccessFixture.controllerBaseUrl,
  hydrateControllerBaseUrl: vi.fn(async () => remoteAccessFixture.controllerBaseUrl),
}));

vi.mock("./remoteAuth", () => ({
  getRemoteAuthSession: () => remoteAccessFixture.session,
  hydrateRemoteAuthSession: vi.fn(async () => {
    remoteAccessFixture.session = remoteAccessFixture.hydratedSession;
    return remoteAccessFixture.hydratedSession;
  }),
  isAlphaPlatformAuthConfigured: () => remoteAccessFixture.alphaPlatformConfigured,
}));

function HookProbe() {
  const state = useRemoteAccessState();
  readySamples.push(state.sessionReady);

  return (
    <dl>
      <div>
        <dt>enabled</dt>
        <dd data-testid="enabled">{String(state.enabled)}</dd>
      </div>
      <div>
        <dt>ready</dt>
        <dd data-testid="ready">{String(state.sessionReady)}</dd>
      </div>
      <div>
        <dt>session</dt>
        <dd data-testid="session">{state.session ? state.session.accessToken : "none"}</dd>
      </div>
    </dl>
  );
}

describe("useRemoteAccessState", () => {
  beforeEach(() => {
    readySamples.length = 0;
    remoteAccessFixture.alphaPlatformConfigured = true;
    remoteAccessFixture.controllerBaseUrl = "https://controller.example";
    remoteAccessFixture.session = null;
    remoteAccessFixture.hydratedSession = null;
    vi.mocked(hydrateControllerBaseUrl).mockClear();
    vi.mocked(hydrateRemoteAuthSession).mockClear();
  });

  it("enables controller access after the secure session hydrates", async () => {
    remoteAccessFixture.hydratedSession = {
      accessToken: "access-token",
      refreshToken: "refresh-token",
      source: "runtime",
    };

    render(<HookProbe />);

    expect(screen.getByTestId("enabled")).toHaveTextContent("false");
    expect(screen.getByTestId("ready")).toHaveTextContent("false");

    await waitFor(() => {
      expect(screen.getByTestId("session")).toHaveTextContent("access-token");
      expect(screen.getByTestId("ready")).toHaveTextContent("true");
      expect(hydrateControllerBaseUrl).toHaveBeenCalledTimes(1);
      expect(hydrateRemoteAuthSession).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByTestId("enabled")).toHaveTextContent("true");
    expect(screen.getByTestId("ready")).toHaveTextContent("true");
    const firstReady = readySamples.indexOf(true);
    expect(firstReady).toBeGreaterThanOrEqual(0);
    expect(readySamples.slice(firstReady).every((ready) => ready)).toBe(true);
    expect(hydrateControllerBaseUrl).toHaveBeenCalledTimes(1);
    expect(hydrateRemoteAuthSession).toHaveBeenCalledTimes(1);
  });

  it("stays disabled when no session is available after hydration", async () => {
    render(<HookProbe />);

    await waitFor(() => {
      expect(screen.getByTestId("ready")).toHaveTextContent("true");
    });

    expect(screen.getByTestId("enabled")).toHaveTextContent("false");
    expect(screen.getByTestId("session")).toHaveTextContent("none");
  });
});