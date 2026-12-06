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
| Desktop Validation and Release | Private-runtime verification, native packages on six targets, Linux installed-package recovery and Windows x64 installed-app Terraria acceptance |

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
