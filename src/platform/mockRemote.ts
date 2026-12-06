/**
 * @deprecated Use `getRemoteApiClient` from `./remoteApi` instead.
 * This module is kept for backwards compatibility during the transition.
 */
export { getRemoteApiClient as listMockRemoteServers } from "./remoteApi";

import { getRemoteApiClient } from "./remoteApi";

/** @deprecated Use `getRemoteApiClient().listServers()` instead. */
export async function listMockRemoteServers_legacy() {
  return getRemoteApiClient().listServers();
}

