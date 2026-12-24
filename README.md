# alphagsm-desktop

A desktop client for managing [AlphaGSM](https://github.com/SectorAlpha/AlphaGSM) game servers.
Built with Tauri 2, React 18, and TypeScript.

Open the Library to manage existing servers, or browse games to download a new
dedicated server. Guided setup prepares this computer, tracks downloads and
helps create a first Terraria world. The finished desktop installer carries its
own AlphaGSM runtime; players do not need to install Python or Node.js.

Browse games starts with **Popular picks**, a curated discovery order rather
than live player counts. Other games follow alphabetically. Choose **Name (A–Z)**
to sort the entire catalog by name; search and installation destinations work
with either ordering.

Native desktop installers are recommended for everyday use. An optional
[Docker desktop deployment](docs/docker-review.md) runs the same Linux app with
a browser viewer and a persistent profile. General settings exposes installation
folders, appearance, update preferences and Docker engine checks.

## Download and install

Open [alphagsm-desktop releases](https://github.com/SectorAlpha/alphagsm-desktop/releases) and choose your computer in the release's download table. Each installer includes the app and its private AlphaGSM runtime.

| Computer | Which download to choose | How to open it |
| --- | --- | --- |
| Windows | **Setup EXE** for x64 (Intel/AMD) or ARM64. An MSI is also available. | Double-click the installer, then open **alphagsm-desktop** from Start. Find your processor under **Settings → System → About → System type**. |
| Mac | **DMG** for Apple silicon or Intel. **About This Mac** shows the chip or processor. | Open the DMG, drag **alphagsm-desktop** into **Applications**, then open it there. |
| Linux | **DEB** for Ubuntu/Debian-family systems, **RPM** for Fedora-family systems, or **AppImage**. Choose x64 or ARM64 for your processor. | Open the DEB or RPM with your software installer. For AppImage, select **Allow executing as program** in the file properties, then open it. |

Availability depends on a maintainer publishing a release. No release has been published yet; testers can use the unsigned [preview builds](#preview-builds) in the meantime.

The desktop checks published GitHub Releases and prompts when a signed update
is available. You can also choose **Check for updates** in the sidebar. Downloads
and restarts require your choice; package-managed installations receive manual
upgrade guidance. See [desktop updates](docs/desktop-updates.md) for supported
formats and release-signing requirements.

Game setup reads AlphaGSM's declared ports, runtime dependencies and publisher
instructions, including Java, .NET, Steam account requirements and game tokens.
These declarations do not establish complete prerequisites or successful hosting
for every catalog entry. Unknown requirements remain explicit in the setup UI.
See [game support evidence](docs/game-support.md) for the catalog review and
the routes exercised with real game servers.

Windows hosting support depends on the selected game and runtime. See
[Windows validation](docs/windows-validation.md) and the
[guided Docker setup](docs/windows-docker-setup.md) for current coverage.
Windows backup/restore roundtrip validation is pending; see the [archive prerequisites](docs/windows-validation.md#backup-and-restore-coverage) before using these operations.

### Preview builds

Preview builds are **unsigned test installers, not releases**. They are built by
the separate [Desktop Preview Build](.github/workflows/desktop-preview.yml)
workflow, which never signs, never creates a GitHub release and is never offered
by the in-app updater. The bundled AlphaGSM core is built from source at a pinned
AlphaGSM commit; it is not a published AlphaGSM release.

To start one (repository write access required):

- **Actions → Desktop Preview Build (unsigned, not a release) → Run workflow**,
  pick the branch, and optionally enter a full AlphaGSM commit SHA (empty uses
  the current `master` commit) and the target set: `windows-linux` (Windows and
  Linux x86_64, the default) or `all-hosted` (adds Linux ARM64 and macOS
  Apple silicon), or
- `gh workflow run desktop-preview.yml --ref <branch> -f alphagsm_revision=<sha>`, or
- add the `preview-build` label to a pull request (it rebuilds on every push
  while the label is present).

To download: open the finished run while signed in to GitHub and, under
**Artifacts**, choose `alphagsm-desktop-preview-<target>-<commit>`
(for example `alphagsm-desktop-preview-windows-x86_64-1a2b3c4d`), or run
`gh run download <run-id> --repo SectorAlpha/alphagsm-desktop`. Each artifact
contains the installers (Windows: Setup EXE and MSI; Linux: DEB, RPM and AppImage;
macOS: DMG), `SHA256SUMS` and `PREVIEW-README.txt`, which records the exact
Desktop and AlphaGSM commits and how to check the checksums. Artifacts expire after
14 days.

Expect Windows SmartScreen and macOS Gatekeeper warnings about an unknown
publisher. On macOS, after the first blocked launch choose **System Settings →
Privacy & Security → Open Anyway**.
Linux packages are not package-signed. Install a published release once one exists.

---

## Contributor prerequisites

| Tool | Version |
|------|---------|
| Node.js | 22 LTS (used by CI) |
| Rust / Cargo | stable (for desktop builds) |
| Tauri CLI | bundled via `src-tauri` |

On Linux, desktop builds and desktop WebDriver tests also require the native Tauri dependencies plus `WebKitWebDriver` from `webkit2gtk-driver`.

Typical Ubuntu / Debian setup:

```bash
sudo apt update
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev pkg-config libgtk-3-dev libglib2.0-dev libpango1.0-dev webkit2gtk-driver
```

---

## Getting Started

### Install dependencies

```bash
npm install
```

### Run the web preview

```bash
npm run dev
```

Opens at `http://localhost:5173`. Uses mocked data — no AlphaGSM installation required.

### Run the desktop app

From a fresh checkout, collect the published core runtime described under **Desktop
installer**, then stage it before starting the development shell:

```bash
ALPHAGSM_RELEASE_LOCK="$PWD/scripts/alphagsm-release-lock.v1.json" ALPHAGSM_RUNTIME_PACK_DIR="$PWD/runtime-pack" npm run desktop:stage-resources
```

```bash
npm run desktop:dev
```

Launches the full Tauri desktop shell. Requires Rust and the native platform dependencies described in the [Tauri v2 prerequisites guide](https://tauri.app/start/prerequisites/).
UI and bridge development can instead explicitly stage `--source-only` resources
with build-only Python 3.12+ after checking out the pinned AlphaGSM source. That mode cannot prepare a clean
computer; testing that flow requires the real private runtime pack.

---

## Building

### Web bundle (frontend only)

```bash
npm run build
```

Output goes to `dist/`.

### Desktop installer

Collect the published AlphaGSM executable for the same OS and architecture as the installer. Build-only Python and Rust are required; the finished installer carries its native core executable and its runtime dependencies.

The production build requires `scripts/alphagsm-release-lock.v1.json`. That file must be generated from a real published core release after its six native ZIPs and checksum sidecars are available. Core and Desktop versions are independent. Generate and commit the lock after core publication; release packaging remains pending until then.

```bash
python3 scripts/pin-alphagsm-release.py --tag "$CORE_TAG" --revision "$CORE_REVISION" --output scripts/alphagsm-release-lock.v1.json
python3 scripts/build-binary-runtime-pack.py --release-lock scripts/alphagsm-release-lock.v1.json --output runtime-pack
ALPHAGSM_RELEASE_LOCK="$PWD/scripts/alphagsm-release-lock.v1.json" ALPHAGSM_RUNTIME_PACK_DIR="$PWD/runtime-pack" npm run desktop:build
```

Use the actual published `vMAJOR.MINOR.PATCH` tag and full source commit for `CORE_TAG` and `CORE_REVISION`. Review and commit the generated lock before release CI. The pin producer verifies all six downloaded archives, checksum sidecars, embedded identity, executable architecture and redistribution notices. The collector preserves the original ZIP bytes. On Windows, use `python` and set both environment variables in the shell before building.

Source-only development remains explicit: check out the `cliSource.revision` from [the legacy source lock](scripts/runtime-pack-sources.v1.json) in `AlphaGSM/` and run `node scripts/stage-desktop-resources.mjs --source-only`. Existing user-installed source runtimes retain their compatibility helpers. Production packs carry the upstream native executable and its redistribution material.

The native bundle contains `resources/runtime-packs/manifest.json` and its target's archive. Setup verifies it again, extracts to a new staging directory, runs the same smoke checks, and activates an immutable version under `AlphaGSM/runtimes/`. `AlphaGSM/alphagsm.conf`, user configuration and server data stay outside the version directory. A failed setup never switches the active version. [Runtime pack contract](docs/runtime-packs.md) describes fixture tests and release evidence.

Produces a platform-native installer in `src-tauri/target/release/bundle/`.

---

## Testing

```bash
npm test
```

Runs unit tests with [Vitest](https://vitest.dev/). All tests are co-located with source files (`*.test.ts` / `*.test.tsx`).

The tested frontend toolchain uses Vite 6 and Vitest 4 with React Router 7.
[Dependency review](docs/dependency-review.md) records the verified updates and remaining development-tool advisories.

Rust bridge seam tests for the real desktop AlphaGSM integration live under `src-tauri/src/alphagsm/` and can be run with:

```bash
source $HOME/.cargo/env
cargo test --manifest-path src-tauri/Cargo.toml runs_status_command_through_resolved_alphagsm_executable -- --nocapture
cargo test --manifest-path src-tauri/Cargo.toml spawns_console_session_against_resolved_alphagsm_executable -- --nocapture
```

There is also a live desktop window harness that drives the real Tauri app through `tauri-driver` and `WebKitWebDriver`:

```bash
source $HOME/.cargo/env
npm run test:desktop:console
```

That harness builds the debug Tauri app, launches the real desktop window, injects a fake `alphagsm` binary into `PATH`, and verifies both one-shot server commands and the PTY-backed mounted console path.

The setup and real-game harnesses use an existing desktop build. After preparing
the private runtime pack above, build their default debug executable with the
Tauri CLI so frontend assets and runtime resources are included:

```bash
ALPHAGSM_RELEASE_LOCK="$PWD/scripts/alphagsm-release-lock.v1.json" ALPHAGSM_RUNTIME_PACK_DIR="$PWD/runtime-pack" npx tauri build --debug --no-bundle
npm run test:desktop:setup
```

Standalone native tests require the embedded frontend. A plain `cargo build`
uses the configured development URL at `localhost:5173`; the harnesses reject
that origin before changing storage or invoking native commands. They also
verify the AlphaGSM title and bridge after reopening the app.

To select a release candidate built with `npm run desktop:build`, set its path
explicitly instead of using the default debug executable:

```bash
ALPHAGSM_DESKTOP_BINARY="$PWD/src-tauri/target/release/alphagsm-desktop" npm run test:desktop:setup
```

The Linux setup and TF2 harnesses extract the matching Debian package for this
release check. For Windows real-game validation, select the installed `.exe`
with `ALPHAGSM_DESKTOP_BINARY`, as the release workflow does.

An opt-in Linux TF2 journey downloads the real dedicated server with anonymous
SteamCMD, checks its configured map through a local A2S query, and exercises
stop/restart and reopening the app. Build a private-runtime desktop first, then
run `ALPHAGSM_REAL_TF2_TEST=1 npm run test:desktop:tf2` with a working native
WebDriver. Its disposable data lives under ignored `.game-acceptance/`; the test
requires 40 GiB free space as a conservative test budget. This is not a publisher
download-size declaration. A successful game-client join is a separate playtest.
The same journey is available through the workflow's optional
[`real_tf2` validation](docs/real-game-ci.md).
When running a journey through Xvfb, use `-noreset` in its server arguments so
closing the app does not reset the display immediately before the reopen check.

If the desktop harness fails on Linux with a GLIBC or `libpthread.so.0` symbol lookup error, the first thing to check is whether `LD_LIBRARY_PATH` or snap-provided runtime libraries are leaking into the WebDriver process environment.

To run in watch mode:

```bash
npm run test:watch
```

---

## Project Structure

```
src/
  app/           # Router and top-level App component
  components/    # Shared UI components (StatCard, JobTimeline, ConsolePanel, Sidebar)
  domain/        # Core domain models (GameServer, ServerStatus, JobRecord, etc.)
  features/
    jobs/        # Job tracking system (progressParser, jobStore, JobsPage)
    local/       # Local AlphaGSM environment detection and API
    servers/     # Server list, server detail, module artwork registry
  platform/      # Runtime capability detection and adapters
  styles/        # Global CSS theme and component styles
  assets/
    module-art/  # Game-specific background artwork (SVG and photo)
    module-logos/# Official game logos (with attribution)

src-tauri/
  src/
    alphagsm/    # Local AlphaGSM discovery, config reading, runner
    commands/    # Tauri command handlers (local_env, config, jobs)
    main.rs      # Tauri app entry point and command registration
```

---

## Architecture Overview

The UI layer never calls AlphaGSM directly. All local operations go through the **Tauri bridge** (`src-tauri/src/commands/`), which:

- discovers the local AlphaGSM installation
- reads and writes config files
- invokes CLI commands and streams output
- normalises output lines into job progress events

The frontend receives data through a **capability adapter** (`src/platform/`), which detects whether the app is running in desktop mode (real Tauri bridge) or web mode (mocked adapters). This keeps the UI decoupled from the underlying data source.

Remote operations are **mocked** during this phase. Mock adapters live in `src/platform/mockRemote.ts`. When real `alphagsm-api` integration is added, those adapters are replaced without touching UI components.

---

## Local AlphaGSM Discovery

On startup, the desktop app looks for a local AlphaGSM installation by:

1. Checking `ALPHAGSM_PATH` environment variable
2. Searching common install locations (`~/linuxgsm`, `/home/*/linuxgsm.sh`, etc.)
3. Reading the detected server index to populate the server list

The required runtime backend (subprocess or Docker) is detected from the local AlphaGSM config. If AlphaGSM is not found, the app displays a clear setup prompt instead of failing silently.

---

## Remote Mode (Mocked)

Remote access via `alphagsm-api` is designed in but not yet wired to a real API. The mock feeds live data-shaped responses that let the UI architecture be validated end-to-end before backend services are available.

When integrating real remote services, replace the mock adapters in `src/platform/mockRemote.ts` with live API clients. No UI component changes should be required.

---

## Attribution

Game module artwork uses either:

- **First-party SVG illustrations** created for this project (tagged _Repository Asset_, first-party license)
- **Unsplash photos** (respective photographer credit and Unsplash License)
- **Wikimedia Commons logos** where official game logos appear (per-entry attribution in `moduleArtwork.ts`)

All attribution data is stored in `src/features/servers/moduleArtwork.ts` and surfaced in the UI.

## License

alphagsm-desktop is licensed under [GPL-3.0-or-later](LICENSE), matching AlphaGSM.
The [project notice](NOTICE) records the copyright and the permission to use
version 3 or any later version.
Bundled dependencies and game artwork retain their own license and attribution notices.

## Continuous integration

Separate workflow-quality, unit-test and native-integration pipelines provide fast feedback.
Release validation builds Windows, Linux and macOS packages on both supported architectures.
See [CI and release checks](docs/ci.md) for manual platform selection and validation scope.

Shared servers can use [restricted access profiles](docs/server-access.md), with
credentials stored in the OS keyring and the same node-local enforcing protocol
used by AlphaGSM and development tools.
