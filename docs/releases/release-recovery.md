# Release signing recovery

Publication is owner-operated. Halt release jobs before investigating suspected
compromise. Preserve public artifact hashes, workflow run IDs, reviewed source
revisions and provider request IDs; avoid recording credentials or raw provider
output in logs or artifacts.

## Updater key

Keep the existing updater public key embedded in `src-tauri/tauri.conf.json`.
Store its private counterpart only in the protected release environment and an
encrypted offline backup with named owners and tested recovery access. Never send
private keys or passwords through chat, commits, issues or release assets.

Protected CI should sign a harmless challenge with the configured private key and
verify it against the embedded public key before release work. A mismatch must
stop publication; changing the public key to make the check pass is not recovery.

For suspected compromise, stop the affected feed immediately and publish incident
guidance through established trusted project channels. An authenticated bridge
release is suitable only while the old key remains trusted. Otherwise require a
verified manual reinstall using independently reviewed provenance and native
publisher information. A lost key cannot authenticate an automatic transition;
never download and automatically trust a replacement public key from a feed.

After backup restoration, verify the same harmless challenge in protected CI and
rehearse a candidate update on supported native packages before resuming.

## Windows provider

For a leaked provider token, revoke the token and signing grants, pause publication
and audit requests/artifacts from the suspected exposure window. Rotate tokens
in the protected environment, never by committing them. HSM-held publisher keys
remain at the provider. Review publisher/policy identity through certificate
renewal; do not rely solely on a short-lived leaf thumbprint.

A rejected or timed-out signing request is a failed candidate. It must not switch
to unsigned output after signed-required policy is activated. Until free provider
approval and native acceptance are actually completed, retain the explicit
`unsigned-bootstrap` status and do not claim a trusted publisher.

## Interrupted release

Published versions are immutable: never replace an existing public payload to add
or repair a signature. Same-source draft retries must reassemble and independently
verify all six native targets, final updater signatures, manifest/proof and exact
download inventory. Download the staged draft again and verify it before the
owner decides to publish. A different source revision needs a new version.

A missing genuine published core lock intentionally blocks Desktop packaging.
Publish and authenticate core through its reviewed release workflow first, then
pin its six ZIPs in a reviewed Desktop change. Temporary CI artifacts and fabricated
locks are not substitutes for a published dependency.
