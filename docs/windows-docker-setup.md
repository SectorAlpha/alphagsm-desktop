# Windows Docker setup

The desktop Setup page expands guided Docker preparation when the configured runtime needs it. Other Windows setups get a collapsed optional guide and a link to Runtime settings; their backend stays unchanged. The native inspector reads Windows/CIM facts, WSL's version and Docker's engine type using fixed commands with bounded execution and output. Missing evidence remains unknown. A responding Linux engine is required by the Windows backend check; an installed executable alone is insufficient.

The installer button opens [Docker's official Windows instructions](https://docs.docker.com/desktop/setup/install/windows-install/). The user runs Docker's interactive installer and reviews its terms there. Windows may request permission or a restart. WSL help opens [Microsoft's installation instructions](https://learn.microsoft.com/en-us/windows/wsl/install). The application never changes Windows features, accepts Docker's license or restarts the computer.

Discovery checks per-user and all-user Desktop locations, then the CLI's configured PATH. Child processes receive the discovered CLI directory without changing the app's global environment. Rechecking after installation works without restarting the desktop app.

Linux tests cover reports, paths, UTF-16 output, timeout/output limits, actions and GUI transitions. Running the vendor installer, OS prompts and actual Windows Linux-engine startup remains a Windows release smoke test.
