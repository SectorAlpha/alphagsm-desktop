//! Package policy is independent of the UI and never accepts a caller-provided target.
pub const STABLE_FEED: &str =
    "https://github.com/SectorAlpha/alphagsm-desktop/releases/latest/download/latest.json";

pub fn automatic_install(
    os: &str,
    bundle: Option<&str>,
    debug: bool,
    appimage: bool,
    mac_app: bool,
) -> bool {
    !debug
        && match (os, bundle) {
            ("linux", Some("appimage")) => appimage,
            ("macos", Some("app")) => mac_app,
            ("windows", Some("msi" | "nsis")) => true,
            _ => false,
        }
}
pub fn exact_target(os: &str, arch: &str, bundle: Option<&str>) -> String {
    let platform = if os == "macos" { "darwin" } else { os };
    let suffix = if os == "windows" && bundle == Some("msi") {
        "-msi"
    } else {
        ""
    };
    format!("{platform}-{arch}{suffix}")
}
pub fn validate_feed(endpoints: &[String], pubkey: &str) -> Result<(), String> {
    if endpoints != [STABLE_FEED] {
        return Err("Desktop updates require the stable AlphaGSM GitHub Releases feed.".into());
    }
    if pubkey.trim().is_empty() {
        return Err(
            "Desktop updates are unavailable: no signature verification key is configured.".into(),
        );
    }
    Ok(())
}

pub fn validate_artifact_url(url: &str) -> Result<(), String> {
    if url.starts_with("https://github.com/SectorAlpha/alphagsm-desktop/releases/download/") {
        Ok(())
    } else {
        Err(
            "The update artifact must come from the official AlphaGSM Desktop GitHub Releases."
                .into(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unsupported_and_debug_packages_require_manual_updates() {
        for (os, bundle) in [
            ("linux", Some("deb")),
            ("linux", Some("rpm")),
            ("linux", None),
            ("windows", None),
        ] {
            assert!(!automatic_install(os, bundle, false, true, true));
        }
        assert!(!automatic_install(
            "linux",
            Some("appimage"),
            true,
            true,
            false
        ));
        assert!(!automatic_install(
            "linux",
            Some("appimage"),
            false,
            false,
            false
        ));
        assert!(!automatic_install(
            "macos",
            Some("app"),
            false,
            false,
            false
        ));
    }
    #[test]
    fn supported_installed_packages_can_update() {
        assert!(automatic_install(
            "linux",
            Some("appimage"),
            false,
            true,
            false
        ));
        assert!(automatic_install("macos", Some("app"), false, false, true));
        assert!(automatic_install(
            "windows",
            Some("msi"),
            false,
            false,
            false
        ));
        assert!(automatic_install(
            "windows",
            Some("nsis"),
            false,
            false,
            false
        ));
    }
    #[test]
    fn windows_msi_never_falls_back_to_canonical_nsis_manifest_entry() {
        assert_eq!(
            exact_target("windows", "x86_64", Some("msi")),
            "windows-x86_64-msi"
        );
        assert_eq!(
            exact_target("windows", "aarch64", Some("nsis")),
            "windows-aarch64"
        );
        assert_eq!(
            exact_target("macos", "aarch64", Some("app")),
            "darwin-aarch64"
        );
        assert_eq!(exact_target("linux", "x86_64", Some("deb")), "linux-x86_64");
    }
    #[test]
    fn artifacts_belong_to_official_https_github_releases() {
        assert!(validate_artifact_url("https://github.com/SectorAlpha/alphagsm-desktop/releases/download/v0.2.0/client.AppImage").is_ok());
        for url in ["http://github.com/SectorAlpha/alphagsm-desktop/releases/download/v0.2.0/client.AppImage",
            "https://github.com.evil.example/SectorAlpha/alphagsm-desktop/releases/download/v0.2.0/client.AppImage",
            "https://github.com/SectorAlpha/another-repo/releases/download/v0.2.0/client.AppImage",
            "https://github.com/SectorAlpha/alphagsm-desktop/releases/latest/download/client.AppImage"] {
            assert!(validate_artifact_url(url).is_err());
        }
    }
    #[test]
    fn only_the_signed_stable_github_feed_is_accepted() {
        assert!(validate_feed(&[STABLE_FEED.into()], "verification-key").is_ok());
        assert!(validate_feed(&[STABLE_FEED.into()], " ").is_err());
        assert!(validate_feed(&[], "verification-key").is_err());
        assert!(
            validate_feed(&["http://localhost/latest.json".into()], "verification-key").is_err()
        );
        assert!(validate_feed(
            &[STABLE_FEED.into(), "https://example.com".into()],
            "verification-key"
        )
        .is_err());
    }
}
