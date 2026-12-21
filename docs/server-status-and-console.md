# Server status and console

The desktop library checks local and saved SSH servers when displayed and every
30 seconds while the window is visible. Opening a server checks it automatically.
Refresh requests share in-flight checks and run at most three at once.

Online means the runtime is running and the game answered its information query.
Player counts and maps appear when the game reports them. Zero players is a valid
result. If a running runtime cannot answer the game query, the server appears
under Unavailable or checking with a separate Runtime running indicator. An
unreachable machine, failed query or unavailable Docker daemon is never reported
as a confirmed stopped server. Confirmed online servers appear before offline
servers, followed by unavailable or checking servers.

SSH checks use the saved machine connection and trusted host keys. They do not
require Sector Alpha sign-in. Server probes have deadlines on both ends of SSH.
Saved SSH nodes require GNU timeout for bounded checks. Game query metadata is
optional and depends on the game's supported protocol and network configuration.

Connect console starts a live output stream. Type a command and press Enter or
Send line. A successful submission confirms writing to the SSH connection. Check
the console output for the game's response. A command that could not be written
remains in the input box, and the UI reports the failure. Reconnect after a lost
connection. Reconnecting and navigating away release the old console listeners.

Existing SSH servers can download and set up only after status confirms they are
stopped. Running and unknown states disable setup with an explanation. Setup
rechecks status immediately before starting, and lifecycle actions refresh the
status. A connected console shows Disconnect instead of another Connect button.
