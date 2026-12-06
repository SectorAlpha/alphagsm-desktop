# Windows validation

The Windows desktop shell and private AlphaGSM runtime must both pass native
Windows checks before a Windows build is accepted. A successful Linux build or
a skipped Windows test does not establish Windows hosting support.

## Supported first release candidate

The first real-game acceptance target is **Windows x64, Terraria vanilla,
process/subprocess**. The official dedicated-server archive includes
`Windows/TerrariaServer.exe`. The versioned
`desktop-terraria-native-platform-v1` patch selects this executable for native
Windows hosting and retains `Linux/TerrariaServer.bin.x86_64` for Linux Docker.
An explicitly configured executable is preserved. The packaged CLI declares
native Terraria support for Windows/Linux x64 and rejects other native targets.
This change applies to the matching runtime source shipped with the desktop
bundle. Its exact source/patch hashes are recorded in the pack. The pinned
upstream checkout remains unchanged.

Terraria variants and other catalog entries do not inherit this game's support
claim. Linux-only SteamCMD installers remain blocked on Windows even when the
game runtime is Docker. Docker hosting also needs a working Linux-container
engine, suitable image, and shared game-data location. The GUI checks those
prerequisites separately. Windows ARM64 remains a desktop/runtime candidate;
Terraria native hosting is not advertised on ARM64 until separately verified.

## Required evidence

The desktop release workflow runs these checks before uploading Windows bundles
or attaching them to a draft release.

| Check | What it establishes | Evidence |
| --- | --- | --- |
| Four upstream native Windows tests, with an exact no-skip assertion | Windows process handles, endpoint file contention, Job Object descendant cleanup, console break events | `windows-native-unit-results.xml` |
| Private runtime pack process check with empty PATH | Bundled Python can start a process, survive the starting invocation, send console input, save/stop, restart and force cleanup without installed Python | `runtime-pack/process-verification.json` |
| Actual Windows x64 installed desktop GUI journey | Verified NSIS installation/payload, GUI preparation, a real Terraria download, world creation/save, observed startup on the selected port, connection address, existing-world restart and reopening the app | `windows-webview-diagnostics/installer.json`, `windows-real-game.json` |
| Native runtime installer test | Verified extraction/activation works using private Python and disposable configured data paths | CI test log |

The real-game test verifies a saved world, fresh game startup logs and the
running runtime. It does not establish a human player's successful join or
LAN/public reachability. The older version-mismatch network probe is not used
as a readiness gate for Terraria 1.4.6.2. A release playtest must still join from the
actual game client and record the endpoint used. Signing, interactive installer
and firewall prompts, clean Windows 11 hardware and Docker Desktop/WSL setup also
remain release checks outside this Linux development environment.

Native desktop GUI automation follows
[Tauri's Windows WebDriver setup](https://tauri.app/develop/tests/webdriver/manual-setup/).
The workflow locates or provisions the signed Microsoft WebView2 Runtime,
downloads a signed EdgeDriver matching that runtime, and uses the real Tauri
executable. The installed Edge browser is not used to infer the WebView2 version.
Provisioning details and native driver logs are retained with the CI evidence.
The subprocess test keeps HOME
unchanged and isolates storage through AlphaGSM configuration and temporary
Windows application-data paths.

The Windows GUI check installs the actual NSIS artifact into a fresh directory
on the disposable hosted runner. It verifies the installed executable against
the build candidate and verifies the runtime archive against its manifest before
launching the installed application. A raw build executable without its bundled
resources is not used as a substitute for an installed-app check.
The executable check accepts only identical bytes or Tauri's exact single
`__TAURI_BUNDLE_TYPE_VAR_UNK` to `__TAURI_BUNDLE_TYPE_VAR_NSS` replacement for
NSIS. Tauri restores the raw executable after bundling, so this tag can differ
between the raw and installed images. Any other byte change fails the check;
both hashes and the verification method are recorded in `installed-binary.json`.

## Evidence from this development environment

On 2026-12-05, Linux x64 passed the packaged-process lifecycle check with private
CPython 3.12.16 and an empty PATH. Configuration tests also verified the Windows
process executable choice, Linux Docker choice, preservation of a custom
executable and rejection of unsupported native operating systems. These tests
exercise the exact patched source but simulate the host metadata. Native Windows
x64 and ARM64 GitHub Actions runners have also executed the private-runtime and
native bridge checks. Full Windows x64 acceptance remains pending until the
real-game GUI journey passes and its evidence is reviewed. A real-client playtest
on Windows 11 remains a separate release check.

On 2026-12-06, the Linux x64 desktop GUI also passed the real Terraria 1.4.6.2
journey: private runtime preparation with an empty PATH, download to the selected
folder and port, guided world creation and save, disabled automatic port
forwarding, stopping and reopening the saved world, and reopening the app. This
is process and saved-world evidence, with no game-client join claim.
