//! Respect an explicitly opted-in native WebDriver session on Windows.
//!
//! Wry supplies its own WebView2 environment options. Recent WebView2 versions
//! can consequently ignore the environment variables supplied by EdgeDriver.
//! Carry the requested debugger and profile into the main window's options
//! before Tauri constructs it. Normal launches retain their configuration.
use std::{ffi::OsStr, path::PathBuf};

struct DriverSettings {
    arguments: String,
    profile: Option<PathBuf>,
}

fn driver_settings(enabled: Option<&str>, arguments: Option<&str>, profile: Option<&OsStr>, configured: Option<&str>) -> Option<DriverSettings> {
    if enabled != Some("true") { return None; }
    let arguments = arguments?.trim();
    if arguments.is_empty() || arguments.len() > 65536 || arguments.chars().any(char::is_control) {
        return None;
    }
    if !arguments.split_whitespace().any(|argument| {
        argument == "--remote-debugging-pipe" || argument.strip_prefix("--remote-debugging-port=")
            .is_some_and(|port| port.parse::<u16>().is_ok())
    }) { return None; }
    // Match the default arguments from the pinned Wry 0.55.1, unless this
    // application already configured its own arguments.
    let existing = configured.unwrap_or("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection");
    Some(DriverSettings {
        arguments: format!("{existing} {arguments}"),
        profile: profile.map(PathBuf::from).filter(|path| path.is_absolute()),
    })
}

#[cfg(windows)]
pub fn apply(config: &mut tauri::utils::config::Config) {
    let enabled = std::env::var("TAURI_WEBVIEW_AUTOMATION").ok();
    let arguments = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").ok();
    let profile = std::env::var_os("WEBVIEW2_USER_DATA_FOLDER");
    apply_driver_configuration(config, enabled.as_deref(), arguments.as_deref(), profile.as_deref());
}

fn apply_driver_configuration(config: &mut tauri::utils::config::Config, enabled: Option<&str>, arguments: Option<&str>, profile: Option<&OsStr>) {
    for window in config.app.windows.iter_mut().filter(|window| window.label == "main") {
        if let Some(settings) = driver_settings(enabled, arguments, profile, window.additional_browser_args.as_deref()) {
            window.additional_browser_args = Some(settings.arguments);
            if let Some(profile) = settings.profile { window.data_directory = Some(profile); }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normal_launch_does_not_change_webview_configuration() {
        for enabled in [None, Some("false"), Some("")] {
            assert!(driver_settings(enabled, Some("--remote-debugging-port=0"), None, None).is_none());
        }
        assert!(driver_settings(Some("true"), None, None, None).is_none());
        assert!(driver_settings(Some("true"), Some("  "), None, None).is_none());
        assert!(driver_settings(Some("true"), Some("--disable-gpu"), None, None).is_none());
    }

    #[test]
    fn driver_debugger_and_profile_reach_the_webview_options() {
        let profile = std::env::temp_dir().join("alphagsm-webdriver-profile");
        let args = "--enable-automation --remote-debugging-port=0 --log-file=\"path with spaces\"";
        let settings = driver_settings(Some("true"), Some(args), Some(profile.as_os_str()), Some("--existing-choice")).unwrap();
        assert_eq!(settings.arguments, format!("--existing-choice {args}"));
        assert_eq!(settings.profile, Some(profile));
    }

    #[test]
    fn automation_preserves_wry_defaults_and_rejects_invalid_values() {
        let settings = driver_settings(Some("true"), Some("--remote-debugging-port=0"), None, None).unwrap();
        assert!(settings.arguments.starts_with("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection "));
        assert!(driver_settings(Some("true"), Some("--remote-debugging-port=0\ninvalid"), None, None).is_none());
        assert!(driver_settings(Some("true"), Some(&format!("--remote-debugging-port=0 {}", "a".repeat(65536))), None, None).is_none());
    }

    #[test]
    fn driver_configuration_changes_only_the_opted_in_main_window() {
        use tauri::utils::config::{Config, WindowConfig};
        let original_profile = std::env::temp_dir().join("original-webview-profile");
        let requested_profile = std::env::temp_dir().join("webdriver-selected-profile");
        let mut config = Config::default();
        config.app.windows = vec![
            WindowConfig { label: "main".into(), additional_browser_args: Some("--configured-choice".into()), data_directory: Some(original_profile), ..Default::default() },
            WindowConfig { label: "preferences".into(), ..Default::default() },
        ];
        let untouched = config.clone();
        apply_driver_configuration(&mut config, None, Some("--remote-debugging-port=0"), Some(requested_profile.as_os_str()));
        assert_eq!(config, untouched);
        apply_driver_configuration(&mut config, Some("true"), Some("--remote-debugging-port=0"), Some(requested_profile.as_os_str()));
        assert_eq!(config.app.windows[0].additional_browser_args.as_deref(), Some("--configured-choice --remote-debugging-port=0"));
        assert_eq!(config.app.windows[0].data_directory.as_deref(), Some(requested_profile.as_path()));
        assert_eq!(config.app.windows[1], untouched.app.windows[1]);
    }
}
