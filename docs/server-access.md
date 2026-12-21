# Shared server access

Open **Settings → Server access** to manage game servers shared with you through
AlphaGSM delegated control. This is separate from a normal administrator SSH
connection. It works without a Sector Alpha sign-in.

The owner provides a one-time JSON access profile. Give it a recognisable name,
paste it into **Add an access profile**, and save. The pasted text is cleared
immediately. The native app stores the profile in your OS credential store;
credentials do not appear in saved-profile metadata, command previews or errors.
If the keyring is locked or unavailable, unlock it and import again. There is no
plaintext fallback.

For a local broker, the profile contains `protocolVersion: 1`, `socketPath`,
`clientId` and `credential`. An SSH profile additionally contains `nodeId`, the
ID of an existing saved SSH machine; the socket path then belongs to that Linux
machine. Only import profiles delivered privately by the server owner. Do not
commit them to source control or paste them into ordinary job output.

Select the saved profile to see its currently accessible servers and permissions.
Only granted actions are available: **View status**, **View logs**, **Start
server**, **Stop server** and **Restart server**. Lifecycle actions return tracked
job status. Recent logs refresh through bounded requests. Access checks refresh
regularly; cached server, log and job data are cleared when access is denied or
cannot be refreshed promptly. Delayed responses cannot extend their freshness.

When an owner permits sharing, **Share access** lets you select a recipient client
ID, servers, a subset of actions and an earlier expiry. The recipient must already
have their own identity, bootstrapped by the owner. Sharing your credential is not
delegation. Further sharing is off by default and cannot exceed your own depth
budget. **Access you shared** shows issued grants and lets you revoke them;
revoking a parent also invalidates all its descendants.

Removing a saved profile forgets it from this computer. Revoking a grant removes
server-side authority. These are different operations.

The node service currently runs on Linux. Native Windows and macOS clients use
the same restricted protocol through saved pinned SSH connections. Owners should
use a dedicated SSH key with a forced broker command and forwarding disabled;
a normal full-shell key keeps its existing authority. The delegated client never
falls back to administrator commands after an error or permission denial.

If access is unavailable, refresh the profile and ask the owner to check the node
service and install a core release supporting `alphagsm control capabilities`.
The app's ordinary update flow updates Desktop; the owner maintains node AlphaGSM.
See [the core setup and protocol guide](https://github.com/SectorAlpha/AlphaGSM/blob/master/docs/delegated-control.md)
for owner bootstrap, container mounts, SSH restrictions, recovery and supported
managed modules.

Browser and screenshot-preview modes do not import profiles, access the keyring
or execute local/SSH requests. Installer availability remains governed by the
normal signed core-release and desktop-release checks. Native access CI is a
separate contract test and does not publish installers.
