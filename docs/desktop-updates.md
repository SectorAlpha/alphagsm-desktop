# Desktop application updates

## Current support

The desktop app does **not** currently check for new application releases or
install its own updates. AlphaGSM runtime/tool updates are a separate feature.
Until application updating is implemented, download a new desktop installer from
the [public releases page](https://github.com/SectorAlpha/alphagsm-desktop/releases).
Do not describe the existing installers as automatically updating.

## Planned update experience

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

## Implementation and release requirements

Use the [Tauri 2 updater plugin](https://v2.tauri.app/plugin/updater/) rather than
executing downloaded replacement scripts. All update artifacts must be signed;
the app must reject invalid signatures. Keep the public verification key in the
app configuration and the private signing key in protected release secrets,
outside source and downloadable artifacts. Back up the signing key securely
before shipping the first updater-enabled version.

1. Add the native updater integration, narrowly scoped frontend permissions,
   startup check, manual check and update UI. Gate these capabilities to native
   desktop mode. The hosted web frontend must not expose local installation.
2. Synchronize the app, Cargo and frontend semantic versions. Configure the
   stable HTTPS feed at
   `https://github.com/SectorAlpha/alphagsm-desktop/releases/latest/download/latest.json`.
   Handle an absent first release without reporting the app as up to date.
3. Extend `desktop-release.yml` and `desktop-release-assets.py` to create signed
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
