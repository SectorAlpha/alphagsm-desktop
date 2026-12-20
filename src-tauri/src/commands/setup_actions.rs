use std::process::Command;

#[tauri::command]
pub async fn open_local_setup_action(action: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut command = if action == "dockerInstaller" {
            official_docker_page()
        } else if action == "wslGuide" {
            if !cfg!(windows) {
                return Err(
                    "Windows setup instructions are only available for a Windows desktop.".into(),
                );
            }
            open_page(crate::alphagsm::windows_docker::WSL_GUIDE)
        } else if action == "startDocker" {
            // Windows exposes this as an explicit optional preparation step,
            // before the user selects Docker as their AlphaGSM backend.
            if !cfg!(windows) {
                let context = crate::alphagsm::discovery::DiscoveryContext::from_system()
                    .map_err(|e| e.to_string())?;
                let env =
                    crate::alphagsm::discovery::discover_local_environment_with_context(&context)
                        .map_err(|e| e.to_string())?;
                if env.runtime_backend != "docker" {
                    return Err("This computer is configured to use a different runtime.".into());
                }
            }
            docker_start()?
        } else {
            return Err("Unknown setup action.".into());
        };
        command.spawn().map_err(|_| {
            "The system setup window could not be opened. Open Docker, then check again."
                .to_string()
        })?;
        Ok("Complete any operating-system prompt, then choose Check again.".into())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn official_docker_page() -> Command {
    let url = if cfg!(windows) {
        crate::alphagsm::windows_docker::DOCKER_WINDOWS_GUIDE
    } else {
        "https://docs.docker.com/get-docker/"
    };
    open_page(url)
}

pub(super) fn open_page(url: &str) -> Command {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new(
            crate::alphagsm::windows_docker::windows_system_tool("rundll32.exe")
                .unwrap_or_else(|| std::path::PathBuf::from(r"C:\Windows\System32\rundll32.exe")),
        );
        cmd.args(["url.dll,FileProtocolHandler", url]);
        cmd
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("/usr/bin/open");
        cmd.arg(url);
        cmd
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let mut cmd = Command::new("xdg-open");
        cmd.arg(url);
        cmd
    }
}

fn docker_start() -> Result<Command, String> {
    #[cfg(target_os = "windows")]
    {
        let context = crate::alphagsm::discovery::DiscoveryContext::from_system()
            .map_err(|_| "Windows setup could not be inspected.".to_string())?;
        let executable = crate::alphagsm::windows_docker::resolve_docker_desktop(&context).ok_or(
            "Docker Desktop was not found. Complete the official installer, then recheck Docker.",
        )?;
        Ok(Command::new(executable))
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("/usr/bin/open");
        cmd.args(["-a", "Docker"]);
        Ok(cmd)
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        // The operating system presents its own permission dialog.
        let mut cmd = Command::new("pkexec");
        cmd.args(["/usr/bin/systemctl", "start", "docker"]);
        Ok(cmd)
    }
}
