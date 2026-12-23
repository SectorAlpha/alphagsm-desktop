# Protected release environment setup

Owner action pending: declaring `environment: desktop-release` in a workflow does
not configure repository protection. Review and apply the following in each
repository's GitHub settings before enabling release publication. No organization
settings, reviewer accounts or signing credentials are changed by this source tree.

For the public repositories, review current GitHub plan support for
[deployment protection rules](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments).
Choose named release reviewers and prevent self-review. Restrict deployments to
the reviewed default branch and matching release tags, while retaining the
workflow's default-branch ancestry and exact version checks. Review any setting
that permits administrators to bypass protection. Do not use maintainer overrides
to work around missing approval or failed verification.

Move `TAURI_SIGNING_PRIVATE_KEY` and its password to the protected release
environment, retaining the same key pair. Remove redundant repository-wide copies
once protected release access has been verified. Future SignPath API tokens belong
only in that protected environment. Branch validation and PR jobs must not receive
production signing credentials. `desktop-validation` requires no signing secrets.

Record the approved public updater-key fingerprint, reviewer roles, backup owners
and recovery rehearsal date. Keep private backup location/access instructions in
owner-controlled secure storage. Do not put machine-specific paths in public docs.

Keep release concurrency enabled and complete all assets/proof before publication.
Review GitHub immutable-release settings as a separate owner decision; do not
change existing published downloads to retrofit authentication. Verify final
release drafts through the documented native, updater and provenance checks before
owner publication.
