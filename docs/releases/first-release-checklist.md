# First release checklist

This is the ordered path from "nothing published" to the first signed AlphaGSM
Desktop release. Nothing in this repository performs these steps automatically;
each one is a maintainer action. Do them in order: Desktop installers cannot be
built by `desktop-release.yml` until a published AlphaGSM core release is pinned.

State when this checklist was written:

- `SectorAlpha/AlphaGSM` has no tags and no releases. Its environments are
  `binary-validation` (unprotected) and `copilot`. `release-signing` does not exist.
- `SectorAlpha/alphagsm-desktop` has no tags, no releases and no environments.
  `TAURI_SIGNING_PRIVATE_KEY` exists only as a repository-wide secret.
- `scripts/alphagsm-release-lock.v1.json` does not exist, so the
  `select-targets` job reports `core_available=false` and every installer job
  is skipped.
- Windows Authenticode (SignPath) is not approved for either repository.

Unsigned test installers are available in the meantime from the separate
[preview workflow](../../README.md#preview-builds). They are not part of this path.

## 1. Protect the release environments (repository settings)

GitHub creates an environment automatically, **without protection**, the first
time a job names it. Create and protect these before any release run.

### AlphaGSM: `release-signing`

Used by the six build jobs in `.github/workflows/binary.yml` when
`release.yml` runs with publication enabled (dry runs use `binary-validation`).

1. **Settings → Environments → New environment → `release-signing`**.
2. Required reviewers: at least one named maintainer; enable
   **Prevent self-review**. Do not allow administrators to bypass.
3. Deployment branches and tags: **Selected branches and tags** → branch
   `master` and tag pattern `v*`.
4. Secrets: none are needed for the first release. The reviewed native signing
   policy (`release/native-signing-policy.json`) is `unsigned-bootstrap` for
   Windows and `unsigned-disclosed` for macOS, so `SIGNPATH_API_TOKEN`, the
   `SIGNPATH_*` variables and the `ALPHAGSM_MACOS_*` / `ALPHAGSM_APPLE_*`
   secrets are not read. Leave them unset.
5. Keep `binary-validation` free of secrets.

### Desktop: `desktop-release` and `desktop-validation`

`desktop-release` is used by `signing-authority`, signed `build-desktop-bundles`
runs, `publish-draft` and `windows-native-signing.yml`. Unsigned PR/branch runs
use `desktop-validation`. See [protected environment setup](protected-environment.md).

1. Create `desktop-release`: required reviewers with **Prevent self-review**,
   no admin bypass, deployment branches and tags limited to `main` and `v*`.
2. Add `TAURI_SIGNING_PRIVATE_KEY` (and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if
   the key has a password) as **environment** secrets of `desktop-release`,
   using the same key pair that matches the public key in
   `src-tauri/tauri.conf.json`. Do not generate a new key: replacing it strands
   every installed app.
3. Create `desktop-validation` with no secrets and no reviewers.
4. After step 13 below has passed `signing-authority` with the environment
   secret, delete the repository-wide `TAURI_SIGNING_PRIVATE_KEY`.
5. Record the updater public-key fingerprint (printed by `signing-authority`),
   reviewer roles, key backup owners and the recovery rehearsal date in
   owner-controlled storage, as [protected-environment.md](protected-environment.md) requires.

## 2. Publish the AlphaGSM core release

Core and Desktop versions are independent. The core version must be plain
`MAJOR.MINOR.PATCH` (no pre-release suffix); the tag is `v` + version, for
example `v0.1.0`. The workflow creates the tag itself on manual publication.

6. **Confirm `master` is green** for `unittest.yaml` and `binary.yml`. The
   release run executes the full `unittest.yaml` suite as its gate.
7. **Dry run** (no tag, no release, no approval needed):
   ```sh
   gh workflow run release.yml --repo SectorAlpha/AlphaGSM --ref master -f version=0.1.0 -f publish=false
   ```
   Verify:
   - jobs `version`, `validate`, `build` (six targets) and `stage` succeed;
   - the `stage` summary says all six native target archives were validated;
   - artifact `validated-release-0.1.0-<revision>` holds 30 files under
     `release-artifacts/` (per target: raw executable, its `.sha256`,
     `.dependencies.txt`, the desktop ZIP `alphagsm-0.1.0-<target>.zip` and its
     `.sha256`) plus `release-manifest.json` and six `native-signing/*.json`
     receipts (Windows `unsigned-bootstrap`, macOS `unsigned-disclosed`, Linux
     `not-applicable`).
8. **Optional, before publishing:** enable GitHub immutable releases for
   AlphaGSM now that the draft flow has been seen to work
   ([code-signing policy](https://github.com/SectorAlpha/AlphaGSM/blob/master/docs/releases/code-signing-policy.md#provenance-and-publication)).
9. **Publish** from `master`:
   ```sh
   gh workflow run release.yml --repo SectorAlpha/AlphaGSM --ref master -f version=0.1.0 -f publish=true
   ```
   (Alternatively push tag `v0.1.0` on a commit in `master`'s history; the
   tag-triggered run uses the same gates.) Approve the `release-signing`
   deployment when asked. The `publish` job attests the artifacts, verifies the
   Sigstore proof with AlphaGSM's own verifier, uploads a private draft,
   re-downloads and compares every byte, then publishes the release as latest.
   Write down the full commit SHA the run built (the `version` job's
   `revision`, which is the run's commit) and which ref started it.
10. **Verify the published release**:
    - `https://github.com/SectorAlpha/AlphaGSM/releases/tag/v0.1.0` is not a
      draft and lists 32 assets: the 30 payload files plus
      `release-manifest.json` and `release-manifest.sigstore.json`;
    - release notes disclose that Windows lacks Authenticode and macOS is not
      Developer ID signed or notarized;
    - provenance verifies with the expected source ref
      (`refs/heads/master` for a manual run, `refs/tags/v0.1.0` for a tag push):
      ```sh
      gh release download v0.1.0 --repo SectorAlpha/AlphaGSM --pattern 'alphagsm-0.1.0-linux-x86_64.zip' --pattern 'release-manifest*'
      gh attestation verify alphagsm-0.1.0-linux-x86_64.zip --bundle release-manifest.sigstore.json \
        --repo SectorAlpha/AlphaGSM --signer-workflow SectorAlpha/AlphaGSM/.github/workflows/release.yml \
        --source-digest <revision> --source-ref refs/heads/master
      ```
    - an extracted `bin/alphagsm --version` prints `AlphaGSM 0.1.0`.

If anything fails, follow
[AlphaGSM release recovery](https://github.com/SectorAlpha/AlphaGSM/blob/master/docs/releases/release-recovery.md).
Never edit or replace assets of a published version; publish a new version.

## 3. Pin the core in Desktop

11. Install the GitHub CLI **2.83.2** exactly (`scripts/core_provenance.py`
    refuses other versions), then on a new branch from `main`:
    ```sh
    python3 scripts/pin-alphagsm-release.py --tag v0.1.0 --revision <revision> \
      --source-ref refs/heads/master --output scripts/alphagsm-release-lock.v1.json
    ```
    Use `--source-ref refs/tags/v0.1.0` if the release was tag-triggered. The
    script refuses drafts, verifies `release-manifest.json` and every ZIP against
    the Sigstore bundle, checks each ZIP's size, SHA-256, embedded version,
    revision, target and executable architecture, and only then writes the lock
    (it also refuses to pin an older version over a newer one). Never write or
    edit the lock by hand.
12. Commit only `scripts/alphagsm-release-lock.v1.json` and open a PR. On that PR,
    `Desktop Validation and Release` now reports `core_available=true` and runs
    `build-desktop-bundles` for all six targets in `desktop-validation`
    (unsigned). It also checks out AlphaGSM at the pinned revision for the native
    Windows tests, so failures there mean the core and Desktop disagree and must
    be fixed before merging. Merge when every target passes.

## 4. Build and publish the signed Desktop release

13. **Version.** `package.json`, `src-tauri/tauri.conf.json` and
    `src-tauri/Cargo.toml` must carry the same stable version (currently
    `0.1.0`); bump all three (and `Cargo.lock`) in a reviewed PR if needed. The
    Desktop tag is `v` + that version, for example `v0.1.0`. The updater feed only
    accepts stable versions.
14. **Signed draft** from `main`, either:
    ```sh
    gh workflow run desktop-release.yml --repo SectorAlpha/alphagsm-desktop --ref main -f publish_draft=true -f validation_target=all
    ```
    or push tag `v0.1.0` on the merged `main` commit. Approve the
    `desktop-release` deployments. `signing-authority` proves the protected key
    matches the embedded public key; the six native jobs build signed updater
    artifacts (Windows native mode is `unsigned-bootstrap`, so no SignPath step
    runs), install and launch every package, and `publish-draft` attaches the
    verified set to a **draft** release.
15. **Verify the draft**: 12 installers (Windows Setup EXE and MSI for x64 and
    ARM64; macOS DMG for x64 and ARM64; Linux DEB, RPM and AppImage for x64 and
    ARM64), their updater signatures, `latest.json` with eight entries, and the
    provenance files. Install at least the Windows x64 and Linux x64 builds by
    hand and confirm first-run setup activates core `0.1.0`.
16. **Publish the draft** by hand as the latest, non-pre-release release. Then
    check `https://github.com/SectorAlpha/alphagsm-desktop/releases/latest/download/latest.json`
    resolves and an installed copy reports it is up to date.
17. Delete the repository-wide `TAURI_SIGNING_PRIVATE_KEY` (step 4 of section 1)
    and update README/docs wording that still describes the pin as pending.

## Windows signing (SignPath) status

- Not approved for AlphaGSM or Desktop. Both repositories ship
  `release/native-signing-policy.json` with Windows `unsigned-bootstrap`;
  release notes and manifests say so.
- No SignPath token or variables are configured, and none are needed for the
  first release. Configuring them changes nothing until a reviewed source change
  switches the policy to `signpath-required`.
- After approval: follow [SignPath onboarding](signpath-onboarding.md) and the
  [Windows signing lifecycle](windows-signing-lifecycle.md), store the token only
  in `release-signing` / `desktop-release`, prove the signed lanes on native
  runners, then switch the policy in a reviewed PR. From then on, missing or
  failed signing blocks publication instead of falling back to unsigned output.
- macOS remains `unsigned-disclosed` (no Developer ID, not notarized); Linux has
  no publisher signature (`not-applicable`).
