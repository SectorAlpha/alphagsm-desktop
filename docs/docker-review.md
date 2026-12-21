# Run alphagsm-desktop in Docker

The native Linux app runs inside a container with its own display and a browser viewer. Its local servers and private AlphaGSM runtime belong to the container. A named volume retains that profile across app and container restarts.

Use a Linux DEB for the same CPU architecture as the Docker host. Build the installer from the desired revision or download a verified preview or release asset. Create a private password file, then pass the installer and password paths to the launcher.

```bash
umask 077
mkdir -p .game-acceptance/desktop-container
openssl rand -hex 4 > .game-acceptance/desktop-container/vnc-password
bash scripts/run-desktop-container.sh /absolute/path/alphagsm-desktop.deb "$PWD/.game-acceptance/desktop-container/vnc-password"
```

Open http://127.0.0.1:6080/vnc.html and enter the password from the file. VNC uses the first eight password characters. The launcher publishes the viewer on loopback. Select Computer setup in the app to prepare its bundled runtime. The app and viewer run under an ordinary container user with a private Xvfb display and D-Bus session.

The native binary remains the preferred desktop installation. This viewer is an
optional container deployment.

The named volume defaults to `alphagsm-desktop-review`. Set `ALPHAGSM_REVIEW_VOLUME` to a new name for a fresh profile. `ALPHAGSM_REVIEW_PORT` and `ALPHAGSM_REVIEW_CONTAINER` select the host port and container name. `ALPHAGSM_REVIEW_IMAGE` selects the image tag (default
`alphagsm-desktop-review:local`). To place temporary build-context files in a
chosen directory, create it and set `TMPDIR` before launching.
Stop the container to close the review session. Start the launcher again with the same volume to reopen it.

The image includes the installed package and graphical dependencies. Building it requires access to Ubuntu’s package repositories. The launcher requires Docker and copies only the installer and container scripts into its temporary build context. The container mounts the password file and its profile volume.

## Game servers and Docker runtimes

The desktop container and game-server containers are separate things. The
provided desktop launcher exposes the browser viewer and keeps the app profile;
it does not publish game ports or provide access to the host Docker engine.
Game servers installed locally in this viewer belong to its container. To make
such a server reachable by players, its required ports need a separate explicit
container configuration. Use a connected SSH machine when managing an existing
external game-server host.

On a regular desktop installation, compatible games can use AlphaGSM's configured
Docker runtime. The desktop currently invokes the host's AlphaGSM CLI rather
than moving installation commands into the `alphagsm-docker` manager. Installing
Docker does not enable Linux-only SteamCMD installers on Windows or macOS; game
setup still checks the selected game's platform support. Docker's presence also
does not prove its engine is running: Computer setup checks the configured
backend before permitting installation.

Changing the global runtime configuration can affect existing servers. General
settings shows runtime and Docker checks, with links to guided setup and advanced
configuration. It does not silently migrate servers between runtimes.

## SSH and official links in the viewer

The image includes the OpenSSH client for key-based remote management. An SSH
identity file must be available inside the container's persistent profile, or
an SSH agent must be explicitly configured. The launcher does not mount your
host's home directory or SSH agent automatically.

The review image has no general-purpose browser or desktop Secret Service.
Open official installer and release links in your host browser when using this
viewer. Sector Alpha sign-in credential persistence inside the container is not
validated; key-based SSH management does not depend on Sector Alpha sign-in.
The native installer uses your normal desktop environment for those features.

## Updating the desktop container

This image installs a DEB, so the app offers manual-update guidance rather than
replacing itself with an AppImage. Download the next matching DEB from GitHub
Releases, stop the existing review container, and run the launcher again with
the same named profile volume and the new installer. Keep that volume to retain
settings and server registrations. Rebuilding the container does not require
creating a fresh profile.

## Browser frontend

Build and serve the shared frontend with SPA routing.

```bash
docker build -f docker/web/Dockerfile -t alphagsm-web-review .
docker run --rm -p 127.0.0.1:8080:80 alphagsm-web-review
```

Open http://127.0.0.1:8080. Preview scenarios such as `/?scenario=local` supply mock data. Native actions require the Tauri app. Check browser deep links directly, including `/games` and `/jobs`, when validating this image.

## Acceptance

For native acceptance, authenticate to the viewer and prepare the computer through the app. Register one instance using Advanced options and Register only. Stop the container, recreate it with the same volume, and verify its instance ID and configured directory in the Library. A fresh volume should start with an empty Library. Use disposable profiles for game installation and backup/restore tests.

The Linux package startup probe in `tests/desktop/linux-release-startup.sh` verifies an installed native window under Xvfb. The interactive viewer additionally exposes keyboard and pointer input for operator-flow review. Run lifecycle tests on the exact package revision being delivered.
