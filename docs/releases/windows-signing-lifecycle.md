# Prepared Windows signing lifecycle

The reviewed source policy remains `unsigned-bootstrap`. Provider activation is
pending. Prepared XML under `release/signpath/` is not an accepted vendor export;
the owner must validate it with SignPath and record approved publisher identity
and exact configuration slugs before changing policy to `signpath-required`.
Missing approval, credentials, timestamp or trusted publisher blocks that mode.
It cannot fall back to unsigned output.

The pinned Tauri CLI 2.12.6 exposes the supported per-format lifecycle. Each MSI
and NSIS lane first creates and discards an unsigned preliminary installer to
stamp that format into the app. Tauri restores the original executable after
bundling, so the documented signing-command callback captures the stamped copy
before that restore, without signing the preliminary output. The captured app
must report the exact format and updater target. An exact GitHub artifact contains the stamped
application. The official pinned SignPath action signs its artifact ID, and the
native verifier checks chain, timestamp, publisher, product/version and machine.
The returned app replaces the source executable without recompilation. After
installed acceptance, each lane restores its hash-bound original compiled input
so the next format starts with an unstamped executable.

Only then does the same format rebundle with binary patching disabled. The custom
hook verifies the accepted app hash, preserves the enumerated upstream NSIS and
WiX extension DLLs only at their exact per-format tool-copy paths,
and records the generated uninstaller. A bounded rendezvous pauses NSIS while a
separate immutable GitHub artifact goes through the official signing action. The
hook resumes only after the workflow explicitly releases a verified returned
uninstaller. Unknown project binaries fail. Current binary-resource mode ships
no compiled Desktop helper; adding one requires an explicit owned path and exact
provider configuration. Core ZIP contents keep their independently verified
upstream signatures.

Final outer installers are uploaded and signed separately. Native acceptance
installs each final installer, compares installed application and uninstaller
bytes, verifies native signatures, checks actual embedded `bundle_type` and its
MSI/NSIS updater target, observes the installed GUI and uninstalls. Receipts bind
the exact installer and application hashes. Tauri updater signatures are created
only after all native byte changes, with the existing updater key and signed
version. Normal release assembly then verifies the eight updater entries, native
receipts and downloaded-draft provenance.

`Windows signing lifecycle preparation` runs source-only fixtures on native x64
and ARM64 hosted runners without provider or updater credentials. Its ephemeral
self-signed certificate tests real Windows signing, separate format stamping,
NSIS hooks, installation, exact bytes, routing and uninstall. Production trust
verification must reject that certificate. These fixtures skip GUI acceptance
and cannot produce a release: evidence is labelled `test-certificate`, and source
resources cannot satisfy the genuine published-core release gate. They prove
hook mechanics, never SignPath approval or a production-trusted publisher.

`Approved Windows native signing candidate` is owner-dispatched from reviewed
main with the protected environment, activated policy and genuine core lock. It
executes the same composite provider lane. Its failure remains a failed candidate;
there is no provider bypass or paid-service fallback.

Provider caller jobs grant `actions: read` so the official action can resolve
immutable GitHub artifact IDs. They grant no Actions write permission.
