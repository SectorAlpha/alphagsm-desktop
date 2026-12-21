# Release authentication and code-signing policy

AlphaGSM Desktop is GPL-3.0-or-later. Source, redistribution notices and upstream
licenses accompany releases. Bundled third-party programs retain their own
publishers and signatures; our signing scope covers project-owned code only.

Three controls have different purposes:

- GitHub/Sigstore provenance binds final downloads and a public inventory to the
  reviewed source revision and release workflow on GitHub-hosted runners.
- Tauri updater signatures authenticate update packages against the public key
  embedded in the installed app. A verified package is checked again at install.
- Native platform signatures identify an OS-trusted publisher. They are separate
  from provenance and updater authentication.

Current native status:

| Platform | Status |
| --- | --- |
| Windows | Unsigned bootstrap; SignPath Foundation enrollment and production approval are pending. No trusted Windows publisher signature is claimed. |
| macOS | Not signed with Apple Developer ID or notarized. Release provenance and update signatures are verified by the release workflow before a draft is prepared. |
| Linux | Native publisher signing is not applicable. Release provenance and updater signatures apply. |

Unsigned macOS builds may require explicit approval under macOS security settings.
Do not disable system-wide security controls. Use the versioned official release
and verify its provenance before approving an app. DEB and RPM installations use
a matching manual package update; AppImage, macOS app and Windows MSI/NSIS retain
their existing supported updater routes.

Every release must contain `release-manifest.json` and
`release-manifest.sigstore.json`. The first inventories final download bytes,
source version/revision, all six native targets and honest native signing status.
The second is the standard GitHub Sigstore bundle. Checksums alone do not establish
authenticity. Verify the inventory and selected download with the official
[GitHub CLI attestation verifier](https://cli.github.com/manual/gh_attestation_verify),
requiring `SectorAlpha/alphagsm-desktop`, signer workflow
`SectorAlpha/alphagsm-desktop/.github/workflows/desktop-release.yml`, the expected
source digest/ref and `--deny-self-hosted-runners`. Determine the expected source
revision from reviewed source/tag history, not solely from downloaded metadata.
Use `--bundle release-manifest.sigstore.json` for the published proof.

AlphaGSM core ZIPs are authenticated separately by the maintainer pinning tool.
It checks the core manifest and each of the exact six ZIP subjects with the
maintained GitHub verifier before atomically updating the reviewed lock. The CLI
inside a downloaded archive is never executed to establish that archive's trust.
GitHub CLI is a maintainer/CI dependency, not an end-user runtime dependency.

The existing updater key is retained. No release process may silently rotate it,
accept an arbitrary replacement key from a feed, or offer a signature bypass.
Missing credentials, mismatched keys or unavailable verification stop publication.
See [recovery](release-recovery.md) and [Windows onboarding](signpath-onboarding.md).
