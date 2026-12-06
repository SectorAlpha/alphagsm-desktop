# Desktop private runtime packs

Each native bundle must contain a version 1 manifest and one matching archive in `resources/runtime-packs/`. Runtime packs are independent of game server payloads. The installer does not download a moving latest CLI, run pip, or use system Python.

```json
{
  "schemaVersion": 1,
  "packs": [{
    "target": "linux-x86_64",
    "version": "0.1.0",
    "archive": "alphagsm-runtime-0.1.0-linux-x86_64.zip",
    "sha256": "<64 lowercase hexadecimal characters>",
    "archiveBytes": 123,
    "unpackedBytes": 456,
    "desktopPatches": ["desktop-preserve-existing-definition-v1"],
    "entryPoints": {
      "cli": "bin/alphagsm",
      "python": "python/bin/python3",
      "catalog": "scripts/runtime_catalog_smoke.py"
    }
  }]
}
```

Windows entry points use `bin/alphagsm.exe` and `python/python.exe`. Targets are `linux`, `macos` and `windows` paired with `x86_64` or `aarch64`. The release workflow builds on a native runner for each target; [GitHub's runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) lists the selected runner labels. A build target's availability does not establish that every game can host on that platform.

The archive has no enclosing directory, links, special files or duplicate paths. The builder omits Python SDK headers/static archives and the optional curses terminal database, whose upstream names conflict on case-insensitive filesystems; AlphaGSM does not use curses. It carries CLI source, the source catalog and aliases, Docker contexts and helper scripts from the same checkout, a native launcher, pinned CPython and exact dependency wheels with their licenses. The launcher invokes its adjacent interpreter without shell/PATH lookup. Helper calls select that same private interpreter and stable config location.

[`scripts/runtime-pack-sources.v1.json`](../scripts/runtime-pack-sources.v1.json) pins AlphaGSM source revision `96655ed1f40632a1e95552fb4652336b63b82889`, CPython 3.12.16 from Python Build Standalone's 20261201 release and every runtime wheel (including transitive dependencies). Sources were checked against the [immutable upstream release](https://github.com/astral-sh/python-build-standalone/releases/tag/20261201) and PyPI package metadata. [Python Build Standalone](https://docs.astral.sh/python-build-standalone/) supplies portable distributions for all six targets. The pack preserves Python and linked-library license notices, wheel licenses and the matching GPL-3.0-or-later AlphaGSM source with its license. AlphaGSM Desktop also uses GPL-3.0-or-later; third-party components retain their own licenses. The webencodings wheel omits its BSD notice, so its upstream v0.5.1 license is separately digest-pinned and included. Release maintainers must retain these notices when changing the source lock.

Before extraction the installer checks the target, archive size and SHA-256 from the manifest carried by the desktop bundle. It checks destination free space, refuses unsafe ZIP paths and links, bounds total extraction size, and smoke-tests the CLI and catalog with an empty PATH in fixture validation. Successful runtimes are renamed on the same filesystem to `AlphaGSM/runtimes/<digest>-<activation-id>`; an atomically replaced `.runtime-current` selects the version. Previous versions remain. The stable `AlphaGSM/alphagsm.conf`, `~/.alphagsm` (or Windows local app data), server definitions, downloads and credentials are never replaced. Interrupted staging directories are not discoverable; a retry always uses a fresh directory. The command layer shares concurrent setup requests through one tracked operation.

A development console bridge build may explicitly set `ALPHAGSM_SOURCE_ONLY_TEST_BUILD=1`. Such builds cannot prepare a clean computer; release staging otherwise fails without a verified pack. `src-tauri/resources/runtime-packs/README.txt` is just a Cargo glob placeholder, never a manifest.

Verification commands:

```bash
python scripts/build-runtime-pack.py --output runtime-pack --version 0.1.0-development
ALPHAGSM_RUNTIME_PACK_DIR="$PWD/runtime-pack" npm run desktop:stage-resources
cargo test --offline --manifest-path src-tauri/Cargo.toml install
ALPHAGSM_TEST_RUNTIME_PACK_DIR="$PWD/runtime-pack" \
  cargo test --offline --manifest-path src-tauri/Cargo.toml installs_real_built_pack_without_system_python -- --ignored --nocapture
```

Run these build commands from the repository root after installing the native Tauri build prerequisites. The final command installs only into a temporary fixture profile. It runs the actual packed interpreter and catalog with no system Python in PATH. CI runs it on all six native targets before bundling. It proves host software preparation; real dedicated server download, start, client join, platform signing and novice usability remain separate release gates. [Windows validation](windows-validation.md) describes the Windows checks and their evidence.

## Desktop source patches

`desktop-preserve-existing-definition-v1` applies only to the pack's copied `src/core/main.py`. The builder verifies the patch JSON SHA-256 from the source lock and requires exactly one matching source anchor. The guard uses `os.path.lexists` immediately before constructing a new `Server`, while AlphaGSM's existing per-server `state_lock` is held. A definition registered by another CLI during GUI preflight is therefore rejected instead of overwritten, including a dangling definition symlink.

The manifest records the patch ID in `desktopPatches`; `runtime-sources.json`, `runtime-patches/applied.json`, the copied patch JSON and `DESKTOP-PATCHES.md` record its source, reason and before/after hashes. The upstream checkout stays clean. The producer creates a register-only Minecraft definition in its disposable profile, adds a sentinel configuration field, repeats create and requires a nonzero exit plus byte-identical saved configuration before producing any archive.

`desktop-terraria-native-platform-v1` selects the official Windows Terraria executable for Windows process hosting and preserves the Linux executable for Docker. It declares native Windows/Linux x64 support and preserves explicit executable overrides. Every produced pack also runs the bundled Python process supervisor across independent invocations with an empty PATH, checks input/save/stop/restart/forced teardown, and emits `process-verification.json`. [Windows validation](windows-validation.md) defines the native OS and real-game GUI gates; configuration tests on Linux alone do not verify Windows hosting.

`desktop-windows-supervisor-relative-command-v1` resolves an explicit relative Windows executable against the requested game directory before process creation. Absolute paths, bare PATH commands, drive-relative paths and later arguments retain their original behavior. Suspended creation and Job Object ownership remain in place. The private-process smoke now launches its worker using a relative executable from a different parent directory, then checks the same console, stop, restart and forced cleanup behavior on every native target.

Eight subsequent input-encoding patches carry a per-game selection from the
process runtime through the screen adapter and private session request to the
supervisor. Only native Windows vanilla Terraria selects `utf-16-le`, matching
the official game's input reader. Default calls and older requests retain
`utf-8`; unsupported values or backends fail before a game is spawned. Encoding
affects only game stdin, with no BOM. Control messages, game output and logs
remain UTF-8. The private-process smoke exercises Unicode, LF/CRLF, independent
control invocations, restart and forced teardown in both encodings on every
native target. The original 14 patch records remain unchanged; the source lock
now contains 22 records.
