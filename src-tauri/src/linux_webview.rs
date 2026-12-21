//! Linux WebKit startup configuration. Set before GTK or WebKit creates threads.

pub fn configure() {
    // WebKit's DMA-BUF renderer can exhaust sync-file descriptors with NVIDIA,
    // freezing the webview while the native window remains open. Use the same
    // renderer setting as our Linux packaging validation, with an explicit opt-in
    // available to users who want to test the DMA-BUF path on their system.
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    fn probe(value: Option<&str>) {
        let mut child = Command::new(std::env::current_exe().unwrap());
        let test_name = format!(
            "{}::startup_probe",
            module_path!().split_once("::").unwrap().1
        );
        child.args(["--exact", &test_name, "--ignored"]);
        child.env_remove("WEBKIT_DISABLE_DMABUF_RENDERER");
        match value {
            Some(value) => {
                child.env("WEBKIT_DISABLE_DMABUF_RENDERER", value);
            }
            None => {}
        }
        child.env("EXPECTED_RENDERER_SETTING", value.unwrap_or("1"));
        assert!(child.status().unwrap().success());
    }

    #[test]
    fn disables_dmabuf_by_default() {
        probe(None);
    }

    #[test]
    fn respects_explicit_renderer_override() {
        probe(Some("0"));
    }

    #[test]
    #[ignore]
    fn startup_probe() {
        super::configure();
        assert_eq!(
            std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER"),
            std::env::var_os("EXPECTED_RENDERER_SETTING")
        );
    }
}
