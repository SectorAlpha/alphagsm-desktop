# Installation folders

Choose a game and destination machine in the new-server flow. The Installation
folder section shows the default folder for that machine and the exact folder
that the new server will use.

The initial default is the machine user's AlphaGSM/servers folder. Each new server
gets its own subfolder named after its stable server ID. Changing and saving the
default affects future installs on that machine. Preferences are stored by the
desktop app separately for this computer and each saved SSH machine.

Use Browse to choose a folder on this computer, or enter an absolute path. For an
SSH machine, enter a path on that machine. A local folder picker cannot browse the
remote filesystem. Choose Use a different folder for this server to override the
default for one installation.

The chosen path is saved in AlphaGSM's server definition. Retrying an interrupted
new installation keeps its original path even if the default has since changed.
Recovery without a verified original path requires checking that server's folder
before continuing. Existing servers keep their paths and files.

Installation validates the selected folder and verifies that the game's setup
keeps it before downloading files. A failure is reported instead of silently
falling back to another directory. The app does not relocate existing server
files or install into a nonempty folder as part of a new-server operation.

Guarded folder setup requires the bundled AlphaGSM runtime or a readable
source-backed installation with its runtime Python environment. The SSH adapter
uses the configured CLI's Python environment, including virtual environments.
