# Free Windows signing onboarding

Status: preparation only. SignPath Foundation has not been approved for these
release lanes. No provider request, GitHub App installation or paid enrollment is
authorized by this checklist.

The repository owner should review the current official
[SignPath Foundation requirements](https://signpath.org/terms) before applying.
Prepare public project identity/source/license links, existing releases, privacy
and uninstall instructions, code-signing policy, MFA, maintainer/reviewer/approver
roles and the complete bundled dependency license inventory. Provider acceptance
of actual bundled components is a separate gate.

After owner approval, request the free service and install its GitHub App only for
the intended repositories. Keep separate core and Desktop project slugs and
production signing policies. Record approved public publisher identity and
artifact configurations under `release/signpath/`; place API tokens only in the
protected release environment. No certificate/private key belongs in this tree.

Desktop inventory must include project-owned application executables, helpers,
MSI and NSIS installers, and generated uninstallers. Preserve bundled upstream
binary signatures; exclude them from project signing rules. Reject wildcard
sign-everything configurations and source, product, version or architecture
mismatches. Validate configuration with the provider itself; fixture tests cannot
establish provider approval.

Retain MSI/NSIS-specific Tauri bundle identification. Each format needs its own
supported build/stamp/sign/bundle lane. Do not globally use `--no-binary-patching`
on unstamped executables. If the pinned CLI cannot preserve each format identity
through signing, first review a compatible CLI upgrade and prove the lifecycle on
native GitHub runners. A generated uninstaller without a supported signing hook
is an explicit integration blocker.

Use the official SignPath action with an exact uploaded artifact ID, a bounded
wait and a separate signed-output directory. Verify final application/helper/
installer/uninstaller signatures using Windows SDK SignTool (`/pa /all /tw`) and
native Authenticode: trusted chain, timestamp, approved publisher/policy and
correct metadata. A provider test certificate is not production trust.

Run install, launch, update and uninstall for both Windows architectures and both
installer formats. The installed application bytes must match the signed accepted
application and select the correct MSI/NSIS updater entry. Only then activate
signed-required policy in a separately reviewed change. Native signing precedes
Tauri signatures, final hashes, launch receipts and provenance. Re-download the
draft and verify final bytes before publication. No automatic paid fallback.


The executable [Windows lifecycle](windows-signing-lifecycle.md) now prepares
separate format lanes, explicit application/uninstaller/installer configurations
and hosted native test-certificate experiments. These are preparatory code;
production vendor validation and trusted-provider acceptance remain mandatory.
