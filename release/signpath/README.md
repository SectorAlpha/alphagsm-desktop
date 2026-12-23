# SignPath configuration state

Provider onboarding is pending. No accepted production artifact configuration or
publisher identity exists in this directory yet. See
[the owner checklist](../../docs/releases/signpath-onboarding.md).

Do not activate signed-required Windows releases from sample XML or mock approval.
Reviewed provider exports must enumerate owned applications/helpers/installers/
uninstallers and preserve third-party binaries. Keep tokens and private material
out of source and artifacts.


The four Desktop XML files are precise proposed configurations for the stamped
application, generated uninstaller and final MSI/NSIS installers. They are pending
vendor validation. The prepared composite action uses real GitHub artifact IDs;
see [the executable lifecycle](../../docs/releases/windows-signing-lifecycle.md).
