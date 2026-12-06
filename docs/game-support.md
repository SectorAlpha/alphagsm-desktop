# Game setup and compatibility evidence

The catalog describes games AlphaGSM can manage. A catalog entry is not proof
that every installer, runtime, game version or operating system has been tested.
The desktop shows declared requirements before setup and keeps unknown
requirements explicit.

## Catalog review

On 2026-12-06, the desktop's static declaration reader inspected all **247**
canonical modules from pinned AlphaGSM commit
`96655ed1f40632a1e95552fb4652336b63b82889`, with the desktop's source patches.
It found **397** requirement notices without executing provider or runtime
hooks:

| Declaration | Modules |
| --- | ---: |
| Anonymous Steam download | 136 |
| Steam download account | 12 |
| Publisher setup | 7 |
| Network ports | 177 |
| User-supplied files or configuration | 45 |
| Native operating systems | 3 |
| Computer dependencies | 9 |
| Java runtime | 8 |

These categories overlap. Missing declarations remain unknown. In particular,
the review does not turn a generated support label or a Docker runtime hook
into a successful installation claim.

The guided form uses only declared port, folder and version inputs. Required
inputs it cannot safely represent lead to manual setup instead of invented
arguments. Minecraft's declared EULA is a separate explicit agreement. Steam
credentials belong to the shared download account in Runtime & Config; Steam
Guard can require additional authentication.

Representative checks cover vanilla Minecraft's Java/EULA requirements,
TShock's .NET dependency, tModLoader's Bash dependency, account-only Steam
downloads, and publisher setup for ASKA and BattleBit. TF2 declares anonymous
Steam app 232250 downloads and additional UDP port offsets. The app does not
invent a TF2 token requirement.

## Real game evidence

| Game and route | Evidence established |
| --- | --- |
| Team Fortress 2, Linux x64 subprocess | Fresh SteamCMD download in GitHub Actions, GUI setup, live Source query, console before and after reopening the app, stop/restart, verified final shutdown and preservation of Steam SDK files |
| Terraria vanilla 1.4.6.2, Linux x64 subprocess | GUI private runtime preparation with an empty PATH, real download, guided world name/size, world creation/save, existing-world restart, app reopen and verified final shutdown |
| Terraria vanilla 1.4.6.2, Windows x64 subprocess | Verified installed NSIS app, private runtime preparation, real download, guided world creation/save, ordinary Stop, saved-world restart, app reopen and verified final shutdown; details in [Windows validation](windows-validation.md) |

The fresh TF2 run is [GitHub Actions run 47599419918](https://github.com/SectorAlpha/alphagsm-desktop/actions/runs/47599419918).
See [real-game CI](real-game-ci.md) for its opt-in workflow and storage budget.
Subsequent local TF2 checks reused that machine's existing isolated game
installation and did not claim another download.

The production Windows installed-app journey passed in
[desktop validation run 47622642528](https://github.com/SectorAlpha/alphagsm-desktop/actions/runs/47622642528).
Linux Terraria also passed the full GUI journey with the same 22 source patches.

Actual player joining, LAN/public access and firewall behavior remain separate
playtests. Windows TF2 installation is not currently advertised: the bundled
AlphaGSM SteamCMD installer for that game is Linux-only. Docker availability
alone does not make that installer Windows-compatible.

The real Windows Terraria probe also found a requirement absent from AlphaGSM's
declarations: the game's x86 native libraries need the Microsoft Visual C++
2010 SP1 x86 runtime (`msvcr100.dll`) and legacy DirectX components
(`d3dx9_41.dll` and `X3DAudio1_7.dll`), plus the managed XNA Framework 4.0.
The desktop's Windows support guide
handles these separately; the catalog audit cannot discover every dependency
inside downloaded game binaries.
