# AlphaGSM Desktop CI foundation

This review branch introduces CI registration before the desktop application.
The existing repository default and validated implementation branch are unchanged.

- Desktop Validation and Release selects Windows, Linux and macOS on x64 and ARM64. Bootstrap jobs verify native runner identity only.
- Unit Tests Bootstrap runs actual standard-library CI selector and CLI tests.
- Desktop Integration Bootstrap registers the Linux native-integration entry point. Real bridge and console tests are supplied by implementation PR #2.
- CI Quality checks every workflow with checksum-pinned actionlint.

The implementation PR replaces registration jobs with real native packages,
frontend tests, serial Rust tests and Tauri console integration. Manual platform
selection uses the same input schema in both PRs; draft publication remains an
explicit all-six-target action.

Merge this CI PR with a merge commit before retargeting implementation PR #2 to
main. No release is published by the bootstrap jobs.

Licensed under GPL-3.0-or-later, matching AlphaGSM.
