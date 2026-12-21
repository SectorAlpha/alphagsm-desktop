# General settings

Open **General settings** from Management to adjust the game library, colour theme, app update checks, and Docker setup.

## Game library

Select **This computer** or a saved SSH machine. Each machine has its own default folder for new game servers. Local folders can be selected with **Browse…**; SSH paths must be full paths on that remote machine.

Save an edited default before installing another game. Existing servers keep their current folders. The installation wizard still offers a folder override for an individual server.

If a machine or its saved settings cannot be loaded, use the retry action or select another machine. Changes are accepted only after the native settings store reports success.

## Appearance and updates

Choose Dark or Light under **Appearance**. The sidebar theme button uses the same preference. Desktop preferences and appearance are saved in the app's nonsecret device-state store for later launches.

**Automatically check for updates** controls background release checks. It does not automatically download, install, or restart the app. **Check for updates** opens the desktop update flow even when background checks are disabled. The installed application version appears alongside these controls.

If saving a preference fails, the previous value remains active and the page reports the error.

## Docker

The Docker section shows the configured local runtime and separately checks the Docker engine, even when current servers use the direct process runtime. A Docker executable being present does not establish that its engine is ready. The status distinguishes an absent client, an unavailable engine, and responding Linux or Windows containers.

**Get Docker** opens the supported official setup action when the client is missing. **Start Docker** opens the system startup action only after you choose it; it never changes your servers' configured runtime. **Set up this computer** opens the guided prerequisite checks, including the Windows Docker flow. Recheck after completing installation or starting the engine.

Changing AlphaGSM's global backend can affect existing servers. Review that configuration deliberately through **Advanced runtime settings**. General settings does not switch the backend or relocate servers. Each SSH machine has separate runtime configuration; the local Docker check is never presented as a remote engine check.

Running the desktop GUI itself in Docker is a separate deployment option, documented in [Docker review](docker-review.md).

## Browser and preview

Appearance remains available in the browser. Machine folder, Docker, update status, and preference-saving operations require the desktop app outside screenshot preview mode. The page provides an explanation instead of invoking native operations or reporting simulated saves.

## Shared server access

**Server access** opens imported, restricted profiles for servers shared with
you. See [Shared server access](server-access.md) for profile storage, granted
actions, sharing, revocation and node requirements.
