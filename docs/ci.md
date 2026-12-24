# Desktop CI and release checks

The CI foundation and application implementation are reviewed in separate PRs.
The foundation registers workflows and checks their configuration without
requiring the desktop source. Its runner checks explicitly report bootstrap
scope. The implementation supplies the real application tests and packaging.

## Pipelines

| Workflow | Implementation checks |
| --- | --- |
| CI Quality | SHA-256-pinned actionlint validates workflow syntax and action expressions |
| Unit Tests | Standard-library CI policy/CLI tests, frontend unit/component tests and production frontend build |
| Desktop Integration Tests | Serial Rust unit suite, command/PTY bridge seams, and a real Tauri window/console harness with an isolated fake CLI |
| Desktop Validation and Release | Private runtime, GUI launch from 12 installers on six targets, Linux recovery and Windows x64 Terraria |
| Desktop Preview Build | Manual or `preview-build`-labelled unsigned test installers with a source-built AlphaGSM core; never signs or publishes (see [Preview builds](../README.md#preview-builds)) |

The application pipelines use supported Node.js 22. The native integration
harness requires Linux Tauri packages and WebKitWebDriver; it does not require
an existing game server or use a developer's normal configuration.

The console harness waits for processes carrying its exact temporary fixture
marker to exit before removing their files. Native installation tests claim
separate temporary directories atomically, including when Windows gives several
parallel tests the same clock timestamp.

## Native builds

| Target | Hosted runner |
| --- | --- |
| `linux-x86_64` | `ubuntu-24.04` |
| `linux-aarch64` | `ubuntu-24.04-arm` |
| `windows-x86_64` | `windows-2025` |
| `windows-aarch64` | `windows-11-arm` |
| `macos-x86_64` | `macos-15-intel` |
| `macos-aarch64` | `macos-15` |

Push and pull-request release checks include all six targets. Manual runs can
select `all` or one exact target. The shared standard-library selector rejects
unknown runners before creating the matrix. Focused runs produce validation
artifacts; draft publication requires all six targets and remains opt-in.

### Binary downloads and release drafts

Each native build records the package SHA-256 after the installed alphagsm-desktop window displays the Server Library. Windows tests both NSIS and MSI, macOS installs from a mounted DMG, and Linux tests the DEB on Ubuntu 24.04, RPM on Fedora 44 and AppImage on Ubuntu. The AppImage receipt records whether FUSE or the runtime's extraction fallback ran. The deeper game and setup journeys still run separately.

The `desktop-installers-<target>` artifacts contain only that target's installers and checksums. The `desktop-bundle-<target>` evidence artifacts contain native launch receipts, runtime verification and diagnostic files. The final job downloads the installer artifacts, checks their hashes again and requires the complete set of twelve before preparing a draft.

For a release, use a tag matching the version in `src-tauri/tauri.conf.json`, for example `v0.1.0` for version `0.1.0`. Alternatively, run the workflow on the desired commit with **all** targets and **publish_draft** enabled. Leave the version input empty to use the installer version for the draft. Review the twelve installers, download table and combined `SHA256SUMS.txt` in GitHub Releases, then publish the draft when ready. Signing and notarization require the publisher's credentials.

For example, run a Linux or macOS packaging check from the implementation branch:

```sh
gh workflow run desktop-release.yml -R SectorAlpha/alphagsm-desktop --ref codex/library-guided-setup -f validation_target=linux-x86_64
gh workflow run desktop-release.yml -R SectorAlpha/alphagsm-desktop --ref codex/library-guided-setup -f validation_target=macos-aarch64
```

Optional real TF2 validation is allowed with `all` or `linux-x86_64`, and stays
disabled by default. Its storage preparation and game evidence contract are
covered in [real-game CI](real-game-ci.md).

Windows native ARM process/package checks do not establish ARM Terraria hosting.
Game-client joining, firewall behavior, interactive installer/UAC prompts,
Docker/WSL and signing remain separate hardware/release checks. See
[Windows validation](windows-validation.md) and [game support](game-support.md).

## Published core prerequisite

Desktop packaging now validates `scripts/alphagsm-release-lock.v1.json` before dispatching native jobs. Generate it only from a published AlphaGSM release using `scripts/pin-alphagsm-release.py`; release packaging waits for the published pin. The six-target lock chooses both the exact source revision used for compatibility tests and the original native ZIP consumed by each collector. Desktop's installer version remains independent. See [the runtime pack contract](runtime-packs.md) for generation and validation commands.

Until that pin exists, the separate preview workflow (`desktop-preview.yml`) builds
unsigned test installers by building the AlphaGSM core from a chosen commit with
AlphaGSM's own `build_binary.py` and `package_binary_release.py`, then staging it
with `scripts/stage-preview-resources.py`. It does not read or create the release
lock, so it cannot satisfy or bypass the release gate. See
[the first release checklist](releases/first-release-checklist.md).
