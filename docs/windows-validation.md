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

Terraria's Windows payload is x86, including its native libraries, even when
the desktop app and private Python are x64. The real-game probe found a missing
`msvcr100.dll` on a clean runner. Native hosting therefore also requires
**Microsoft Visual C++ 2010 SP1 x86**, version 10.0.40219.325 or later in the
10.0 family. Installing only the x64 package or the current v14 package does
not satisfy this check. Microsoft lists the separate legacy package in its
[redistributable downloads](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist/).

After that installation, the next real-game probe identified the separate
DirectX dependency `d3dx9_41.dll`. Inspection of the server's embedded native
library names also identified `X3DAudio1_7.dll`. Both are provided by Microsoft's
[DirectX End-User Runtimes (June 2010)](https://www.microsoft.com/en-us/download/details.aspx?id=8109).
The DirectX version built into current Windows does not itself establish that
these optional legacy components are installed.

With those native libraries present, Terraria's next launch identified the
managed `Microsoft.Xna.Framework, Version=4.0.0.0` dependency. The third package
is [Microsoft XNA Framework Redistributable 4.0 Refresh](https://www.microsoft.com/en-us/download/details.aspx?id=27598).
Its framework assemblies must be available to the game's .NET Framework
runtime; finding the native DirectX DLLs alone is insufficient.

The desktop checks the actual x86 component files and versions. Its explicit
Windows-support action downloads the selected fixed package from Microsoft,
checks its size and SHA-256, verifies a valid Microsoft Authenticode signature,
then opens the interactive installer. Each package needs a separate explicit
action; a stale selection cannot silently install a different prerequisite.
The Microsoft
license, Windows permission prompt and any restart request remain visible to
the user. The package and DLLs are not redistributed inside the desktop bundle.
The user can also open the official Microsoft download page and recheck.

CI prepares these prerequisites with the same pinned official packages on its
disposable GitHub-hosted Windows x64 runner. Only that guarded CI script uses
unattended arguments. It verifies the installed x86 files, records the before
and after state in the prerequisite JSON reports, and refuses to proceed
if a restart is required. Component checks exercise the missing, canceled and
failed support flows; the real GUI game journey exercises the ready state.
Interactive UAC/license behavior still needs the Windows 11 hardware playtest.

Restart requests remain authoritative across app restarts. The stored boot
identity is compared with the next Windows boot; DLL files becoming visible
does not clear a pending restart. The fixed PowerShell CIM query has a
10-second bound. A [native x64/ARM timing probe](https://github.com/SectorAlpha/alphagsm-desktop/actions/runs/47613591964)
measured a healthy ARM cold query at 4.953 seconds and repeated queries at
0.453 seconds; all boot identities were stable. A timeout keeps restart state
pending, and CI executes the real query twice without a warm-up or skip.

Windows support helpers use the fixed Windows PowerShell executable and its
own system modules, with no change to the parent environment. A
[native signature diagnostic](https://github.com/SectorAlpha/alphagsm-desktop/actions/runs/47615017605)
confirmed that inheriting PowerShell 7 module paths could prevent the built-in
Windows PowerShell signature cmdlet from loading. The same pinned files were
valid with the matching system-module directory, including while protected by
the application's read lock. The production download/signature/extraction test
checks all three actual packages before installed-app acceptance.

The real Windows game also exposed a console-input difference. Terraria
1.4.6.2 selects UTF-16LE for its standard input on Windows, while its output
remains UTF-8. A [controlled native comparison](https://github.com/SectorAlpha/alphagsm-desktop/actions/runs/47621155850)
changed only input encoding in a disposable extracted runtime. The original
AlphaGSM Stop command then exited successfully, with the game and supervisor
absent and their endpoint retired before cleanup. This diagnostic establishes
the cause of the earlier shutdown failure; it is separate from acceptance of
the production patch and installed application.

The production fix is carried by eight versioned, checksum-pinned patches. The
vanilla game's Windows process hook selects UTF-16LE; other games and older
session requests retain UTF-8. Invalid values and unsupported process backends
are rejected before spawning. The production
[native-world run](https://github.com/SectorAlpha/alphagsm-desktop/actions/runs/47622674054)
then passed the same ordinary Stop check with no diagnostic override and
byte-identical runtime source before and after the test.

Long lifecycle commands also run off the desktop UI dispatcher. The native
console harness holds a fixture Stop command open and requires a separate
environment-inspection request to finish before releasing Stop. This checks
that inventory and connection checks remain responsive during shutdown.

Terraria variants and other catalog entries do not inherit this game's support
claim. Linux-only SteamCMD installers remain blocked on Windows even when the
game runtime is Docker. Docker hosting also needs a working Linux-container
engine, suitable image, and shared game-data location. The GUI checks those
prerequisites separately. Windows ARM64 remains a desktop/runtime candidate;
Terraria native hosting is not advertised on ARM64 until separately verified.

## Backup and restore coverage

Current Windows validation covers native binaries, resources, process behavior
and Terraria world lifecycle. Archive round-trip validation is pending.

AlphaGSM currently invokes external `zip` for backups and `unzip` for restores.
Provide compatible `zip`/`unzip` commands on PATH as operating-system
prerequisites. The current default backup timestamp contains colons, which
[Windows forbids in normal filenames](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file).
In **Runtime & Config → User config**, configure a filename-safe format before
creating Windows backups:

```ini
[backup]
timestamptformat = %Y.%m.%d %H-%M-%S.%f
```

`timestamptformat` is the existing AlphaGSM configuration key, including its
spelling. Configured environments with compatible tools and the filename-safe
format may perform these operations. Native Windows acceptance still needs an
actual backup, changed fixture, exact archive restore and content verification,
plus archiver failure and prior-archive preservation checks.

The Windows x64 installed-package lane now requires that archive journey through
`scripts/verify-windows-backups.py`, once the genuine published core release lock
is available. It verifies the installed NSIS runtime ZIP and executable against
that lock, extracts those exact core bytes into a disposable profile, and runs
the ordinary CLI with tiny world/config fixtures. This is compiled-core archive
acceptance, separate from the desktop GUI game journey.

CI provides [MSYS2's zip](https://github.com/msys2/MSYS2-packages/tree/master/zip)
and [unzip](https://github.com/msys2/MSYS2-packages/tree/master/unzip) packages
through its signed package manager. Both carry Info-ZIP license notices; the
package installation retains them, and the acceptance report records their
hashes, package versions and actual tool/DLL hashes. These tools are disposable
runner prerequisites and are not redistributed in the application. The tested
core receives only the staged archiver directory and Windows system directories
on PATH, with host Python, source imports and global AlphaGSM configuration
excluded. Missing tools or notices fail the check. Native execution and its
`windows-archive-acceptance.json` report remain pending until that lane runs.

## Required evidence

The desktop release workflow runs these checks before uploading Windows bundles
or attaching them to a draft release.

| Check | What it establishes | Evidence |
| --- | --- | --- |
| Four upstream native Windows tests, with an exact no-skip assertion | Windows process handles, endpoint file contention, Job Object descendant cleanup, console break events | `windows-native-unit-results.xml` |
| Release-locked native core resources | Original upstream ZIP, native target, protocol, executable checksum and redistribution notices match the published release pin | `runtime-pack/manifest.json`, bundled ZIP and its `release.json` |
| Actual Windows x64 installed desktop GUI journey | Verified NSIS installation/payload, GUI preparation, a real Terraria download, world creation/save, observed startup on the selected port, connection address, ordinary Stop, existing-world restart, reopening the app and final shutdown | `windows-webview-diagnostics/installer.json`, `windows-real-game.json` |
| Native runtime installer test | Verified release-locked extraction/activation and core desktop operations work without system Python in disposable configured data paths | CI test log |
| Windows x64 installed core archive journey | Exact packaged core, documented safe timestamp, real zip/unzip backup and byte-verified restore, nonzero backup failure with unchanged prior archive | `windows-archive-acceptance.json` |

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
For app-reopen acceptance, the harness retains the same WebView profile and
waits up to 20 seconds for the owned app/browser processes to exit and existing
Preferences/Local State files to become readable JSON objects. EdgeDriver can
finish Quit before WebView2 has released its profile resources; Microsoft's
[BrowserProcessExited documentation](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2environment5)
describes that lifecycle boundary. Readiness diagnostics contain only counts,
flags and file sizes. The harness does not reset the profile, retry NewSession
or extend the game lifecycle budgets.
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
native bridge checks. A real-client playtest on Windows 11 remains a separate
release check.

On 2026-12-06, the Linux x64 desktop GUI also passed the real Terraria 1.4.6.2
journey: private runtime preparation with an empty PATH, download to the selected
folder and port, guided world creation and save, disabled automatic port
forwarding, stopping and reopening the saved world, and reopening the app. This
is process and saved-world evidence, with no game-client join claim.

On 2026-12-06, [Windows native-world run 47611805653](https://github.com/SectorAlpha/alphagsm-desktop/actions/runs/47611805653)
passed after installing and verifying all three official Microsoft packages.
The private AlphaGSM runtime created and saved a Small world, observed the
selected port and running game, and verified force-stop cleanup before deleting
the isolated test profile. This establishes actual Windows world creation and
save; the installed desktop GUI journey remains a separate gate above.

On 2026-12-06, the Windows x64 job in
[desktop validation run 47622642528](https://github.com/SectorAlpha/alphagsm-desktop/actions/runs/47622642528)
passed the installed NSIS application journey against source
`135b1547e0771a56e78c81d04ee0d242a18a988a`. Its reviewed
`windows-real-game.json` records Terraria 1.4.6.2, all three verified support
packages, a Small world named Weekend world, UTF-16LE input on real game
requests, ordinary Stop, existing-world Start, app reopen and verified final
shutdown. The runtime contains all 22 production patches; no diagnostic source
override was used. The installer verification and actual private-process smoke
reports are retained in the same job artifact. Windows ARM64 passed its native
bridge/process checks and MSI/NSIS builds, including both input encodings; that
does not establish ARM64 Terraria gameplay.
