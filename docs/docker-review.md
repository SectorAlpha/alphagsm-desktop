# Run alphagsm-desktop in Docker

The native Linux app runs inside a container with its own display and a browser viewer. Its local servers and private AlphaGSM runtime belong to the container. A named volume retains that profile across app and container restarts.

Use a Linux DEB for the same CPU architecture as the Docker host. Build the installer from the desired revision or download a verified preview or release asset. Create a private password file, then pass the installer and password paths to the launcher.

```bash
umask 077
openssl rand -hex 4 > /tmp/alphagsm-vnc-password
bash scripts/run-desktop-container.sh /absolute/path/alphagsm-desktop.deb /tmp/alphagsm-vnc-password
```

Open http://127.0.0.1:6080/vnc.html and enter the password from the file. VNC uses the first eight password characters. The launcher publishes the viewer on loopback. Select Computer setup in the app to prepare its bundled runtime. The app and viewer run under an ordinary container user with a private Xvfb display and D-Bus session.

The named volume defaults to `alphagsm-desktop-review`. Set `ALPHAGSM_REVIEW_VOLUME` to a new name for a fresh profile. `ALPHAGSM_REVIEW_PORT` and `ALPHAGSM_REVIEW_CONTAINER` select the host port and container name. Stop the container to close the review session. Start the launcher again with the same volume to reopen it.

The image includes the installed package and graphical dependencies. Building it requires access to Ubuntu’s package repositories. The launcher requires Docker and copies only the installer and container scripts into its temporary build context. The container mounts the password file and its profile volume.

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
