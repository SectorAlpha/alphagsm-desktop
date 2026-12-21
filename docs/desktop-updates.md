# Desktop application updates

## Current support

The desktop app checks the published stable GitHub Releases update feed five
seconds after startup and provides **Check for updates** in its sidebar. A newer
release offers notes, **Download update**, and **Later**. Downloaded updates must
pass signature verification before **Restart to update** becomes available.
The client checks for active jobs and consoles again immediately before
installation and prevents new operations from racing application replacement.

GitHub is the source of truth. The fixed stable feed is
`https://github.com/SectorAlpha/alphagsm-desktop/releases/latest/download/latest.json`.
Development builds, CI artifacts and draft releases are never update sources.
If the feed has not been published, the manual check explains that it is
unavailable; it does not incorrectly report the installation as up to date.
AlphaGSM runtime/tool updates remain a separate feature.

In-app installation supports native Windows NSIS and MSI packages (with separate
manifest entries), macOS application bundles and Linux AppImages. Linux DEB/RPM
packages, raw portable executables and debug builds receive a link to the
[public releases page](https://github.com/SectorAlpha/alphagsm-desktop/releases)
for an appropriate manual upgrade. The hosted browser UI has no native updater.

Production publication still requires maintainers to configure the release
signing secret and publish a tested stable release. Implementing the client does
not itself publish a release.

## Update experience

- Check the stable release feed after startup without blocking the Library.
  Provide a manual **Check for updates** action with the installed version.
- When a newer version is available, show its version, release notes,
  **Download update**, and **Later**. Do not download or restart without the
  user's choice. Dismissing the prompt should keep the app usable.
- Show download progress, verification, and actionable network or installation
  errors. A failed background check should not obscure server operations.
- Offer **Restart to update** after download and defer replacement while desktop
  jobs or console sessions are active. Explain that restarting the client
  disconnects its consoles; do not issue stop commands to game servers.
- Preserve application identity, settings, SSH credentials, game installation
  folders and server registrations. Update the client separately from installing
  or migrating managed AlphaGSM runtimes.

## Release requirements

Use the [Tauri 2 updater plugin](https://v2.tauri.app/plugin/updater/) rather than
executing downloaded replacement scripts. All update artifacts must be signed;
the app must reject invalid signatures. Keep the public verification key in the
app configuration and the private signing key in protected release secrets,
outside source and downloadable artifacts. Back up the signing key securely
before shipping the first updater-enabled version.

1. The native bridge owns checked metadata and verified download bytes. The
   frontend cannot supply update URLs, signing keys or replacement payloads.
   No general updater or URL-opener permission is exposed to the webview.
2. Keep the app, Cargo and frontend semantic versions synchronized. Use the
   stable HTTPS feed at
   `https://github.com/SectorAlpha/alphagsm-desktop/releases/latest/download/latest.json`.
   Handle an absent first release without reporting the app as up to date.
3. `desktop-release.yml` and `desktop-release-assets.py` create signed
   updater artifacts and assemble a manifest for all six native targets:
   Windows, Linux and macOS, each x64 and ARM64. The manifest must match the
   actual version, platform, architecture, signature and download URL.
4. Keep signing and publication separate from pull-request validation. Missing
   signing credentials must block publishing an updater release, while PRs
   still run UI, configuration and manifest checks without production secrets.
   Upload the complete verified manifest and bundles to a draft; make the feed
   visible only with a deliberately published stable release. Do not serve
   drafts or development CI artifacts as stable updates.
5. Support in-app installation for the formats supported by Tauri: Windows
   installers, macOS application bundles and Linux AppImages. For Linux DEB/RPM
   installations, offer the matching package download or package-manager path;
   do not claim the AppImage updater can replace a package-managed install.
   Other portable formats require an explicit supported update route.

## Acceptance checks before shipping

- Exercise no update, newer version, dismissed prompt, offline connection,
  missing feed, malformed metadata, wrong architecture, invalid signature,
  interrupted download, installation failure and active-job deferral.
- Run an actual old-to-new signed update on Windows, Linux AppImage and macOS,
  including relaunch and persistent state. Verify all six target entries and
  retain native CI evidence for platform-specific behavior.
- Verify DEB/RPM users receive accurate manual-update guidance and that browser
  mode never invokes native update operations.
- Confirm downloaded update contents and runtime staging exclude private plans,
  machine-specific configuration, local QA evidence and signing secrets.

Versions shipped without the updater cannot retroactively display its prompt.
Those users must install an updater-enabled release once before subsequent
in-app upgrades can work.

## Maintainer signing setup

Store the matching private signing key as the GitHub Actions repository secret
`TAURI_SIGNING_PRIVATE_KEY`. If the key is password protected, also set
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Only the public verification key belongs
in `src-tauri/tauri.conf.json`; never commit private keys or include them in an
artifact, runtime pack or documentation. Keep a secure offline backup: replacing
the verification key breaks the update trust chain for already-installed apps.

Ordinary push and pull-request builds remain unsigned validation builds and do
not receive the production signing key. Signed builds run for release tags or
an explicit draft-release request on the default branch or a tag. Missing keys
block publication. Assembly verifies every payload using the standard minisign
verifier, includes both Windows installer formats, and writes the eight-entry
`latest.json` only after the full six-platform package set passes its checks.
The workflow attaches the result to a draft release; publishing it remains an
explicit maintainer action.


The updater now reports **Downloading → Verifying → Ready to install** separately.
Closing the prompt leaves server controls available. A verification failure offers
a retry or matching official manual download, with no bypass. Native installation
rechecks the signature and authenticated version immediately before replacement.
The maintained updater requires the signed version to match feed metadata;
release signatures are produced by the pinned Tauri CLI with version binding.
The existing embedded updater public key remains unchanged.

Release provenance and native publisher status are distinct. macOS is not signed
with Apple Developer ID or notarized. Windows remains explicitly unsigned bootstrap
until the free provider is approved and all native signing lanes pass. See the
[public signing policy](releases/code-signing-policy.md) and
[recovery runbook](releases/release-recovery.md).
