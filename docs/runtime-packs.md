# Published core runtime packs

A production Desktop installer preserves the upstream AlphaGSM ZIP for its native OS and CPU. Core and Desktop versions are independent. The supported targets are Windows, Linux and macOS on x86_64 and aarch64.

Production requires a reviewed `scripts/alphagsm-release-lock.v1.json`, generated with `scripts/pin-alphagsm-release.py --tag "$CORE_TAG" --revision "$CORE_REVISION" --output scripts/alphagsm-release-lock.v1.json`. Publication must already be complete: the producer rejects drafts, missing target ZIPs/sidecars, digest or size mismatches, wrong embedded version/revision/target/protocol, unsafe ZIP paths, wrong executable architecture, and missing license, credits or native notices. It publishes the lock only after checking all six archives. Generate and commit the production lock after core publication. Local CI candidates provide separate acceptance evidence while publication is pending.

The version-one release lock records `repository`, `tag`, `version`, `revision`, `protocolVersion`, `releaseUrl` and exactly six `assets`. Each target's asset carries the upstream `name`, canonical public `url`, archive `sha256` and byte `size`.

`build-binary-runtime-pack.py --release-lock PATH --output runtime-pack` selects the native target and verifies the original archive again. It emits a schema-two runtime manifest containing one pack with `target`, core `version`, `archive`, `sha256`, `archiveBytes`, `unpackedBytes`, `entryPoints.cli`, and `alphaGsm` release identity. The ZIP includes its own `release.json`, executable digest, source URL, config template, GPL license, credits and redistribution notices.

Set `ALPHAGSM_RUNTIME_PACK_DIR` and `ALPHAGSM_RELEASE_LOCK` before staging or bundling. Staging validates the copied ZIP against both lock and manifest before replacing the generated resource directory. Persistent advisory locks serialize publication; failed validation leaves the previous resources intact. Staging replaces the generated resource directory with the selected native pack, licenses, templates and compatibility helpers. Application-owned helpers remain available for existing external source installations.


At setup, Rust verifies size, SHA-256, entry paths, native target, protocol and embedded release identity before activating an immutable runtime version. It runs the executable's version, capabilities and catalog probes with an isolated profile. A failed refresh preserves the previous active runtime pointer, stable config and server data. The opt-in native installer acceptance test executes all seven structured operations with an empty PATH.

Installation-folder support is negotiated through the additive `installation-folder` operation. A supporting native core validates the chosen folder, persists it under the server state lock, and guards setup before installing files. Older native cores receive an upgrade message for this operation; the Desktop never substitutes host Python or silently ignores the folder. Existing source installations retain their application-owned compatibility helper.

Source-only development is available through `--source-only`, using the pinned source export and compatibility helpers. `--legacy-source-pack-test` is an explicit archived-fixture path for testing the old pack format. These paths support development and compatibility fixtures. Production CI requires the published release lock before dispatching six native installer builds.

The legacy source pack remains available only for compatibility fixtures. [`scripts/runtime-pack-sources.v1.json`](../scripts/runtime-pack-sources.v1.json) pins AlphaGSM source revision `96655ed1f40632a1e95552fb4652336b63b82889`, CPython 3.12.16 from Python Build Standalone's 20261201 release and every runtime wheel (including transitive dependencies). Sources were checked against the [immutable upstream release](https://github.com/astral-sh/python-build-standalone/releases/tag/20261201) and PyPI package metadata. [Python Build Standalone](https://docs.astral.sh/python-build-standalone/) supplies portable distributions for all six targets. The pack preserves Python and linked-library license notices, wheel licenses and the matching GPL-3.0-or-later AlphaGSM source with its license. alphagsm-desktop also uses GPL-3.0-or-later; third-party components retain their own licenses. The webencodings wheel omits its BSD notice, so its upstream v0.5.1 license is separately digest-pinned and included. Release maintainers must retain these notices when changing the source lock.

Validation commands:

```bash
python -m unittest discover -s tests/desktop -p 'test_*runtime*.py'
ALPHAGSM_TEST_RUNTIME_PACK_DIR="$PWD/runtime-pack" cargo test --manifest-path src-tauri/Cargo.toml installs_real_built_pack_without_system_python -- --ignored --nocapture
```

Run native installer acceptance on every target and format after pinning the published core. CI artifacts and locally produced candidates remain explicitly unpublished evidence until those public assets exist.

## Review checks while the published core pin is pending

Pull requests and non-publishing branch/manual validation report an explicit
packaging-readiness notice when `scripts/alphagsm-release-lock.v1.json` is absent.
Consumer/archive contract tests and the separate source-compatibility desktop
bridge checks still run. Installer and download-assembly jobs do not run without
the genuine pin; their absence is not six-platform binary acceptance.

A malformed existing pin always fails. Tag builds and explicit draft-publication
requests also fail before dispatch if the pin is missing. No placeholder release
lock is generated. After the upstream release is published, use
`pin-alphagsm-release.py` to validate all six original archives and sidecars, commit
the resulting lock, and rerun the full native package/backup acceptance matrix.
Core and Desktop release versions remain independent.


Core pin creation authenticates `release-manifest.json` and each of the six ZIPs
against `release-manifest.sigstore.json` before writing any lock. Install the
reviewed GitHub CLI 2.83.2 (maintainer tooling only), then supply the full reviewed
core revision and its trusted source ref explicitly:

```sh
python scripts/pin-alphagsm-release.py --tag v1.2.3 --revision REVIEWED_FULL_SHA --source-ref refs/tags/v1.2.3 --output scripts/alphagsm-release-lock.v1.json
```

Only `refs/heads/master` or the matching version tag can pass. The lock records
manifest/proof SHA-256 values and signer workflow alongside the existing exact
ZIP URLs, hashes and architecture data. Existing unauthenticated locks must be
regenerated from a genuinely published release, never filled in by hand. See the
[release authentication policy](releases/code-signing-policy.md).
