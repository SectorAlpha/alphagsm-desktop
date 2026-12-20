use super::discovery::{resolve_config_paths, DiscoveryContext};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalGameModule {
    pub id: String,
    pub display_name: String,
    pub namespace: Option<String>,
    pub aliases: Vec<String>,
    pub supported: bool,
    pub disabled_reason: Option<String>,
    #[serde(skip)]
    pub(crate) install_platforms: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, Default)]
struct ModuleAliasPayload {
    #[serde(default)]
    aliases: HashMap<String, String>,
    #[serde(default)]
    namespace_defaults: HashMap<String, String>,
}

const HELPER_MODULES: &[&str] = &[
    "factorio",
    "minecraft.jardownload",
    "minecraft.properties_config",
    "minecraft.papermc",
    "terraria.common",
];

pub fn list_local_game_modules() -> Result<Vec<LocalGameModule>, String> {
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    list_local_game_modules_with_context(&context)
}

pub(crate) fn list_local_game_modules_with_context(context: &DiscoveryContext) -> Result<Vec<LocalGameModule>, String> {
    let alphagsm_root = resolve_config_paths(context)
        .alphagsm_root
        .ok_or_else(|| {
            "AlphaGSM root could not be resolved for module catalog discovery.".to_string()
        })?;
    if super::desktop_cli::uses_binary_api(&alphagsm_root) {
        let mut command = super::desktop_cli::command(context, &alphagsm_root, "catalog")?;
        let bytes = super::windows_docker::bounded_output_with_limit(&mut command, std::time::Duration::from_secs(30), 1024 * 1024)
            .ok_or("The released AlphaGSM executable could not read its game catalog.")?;
        let catalog: BinaryCatalog = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
        return Ok(module_rows(catalog.modules, &catalog.aliases, &catalog.disabled, &catalog.install_platforms));
    }
    let gamemodule_dir = alphagsm_root.join("src").join("gamemodules");
    let alias_path = alphagsm_root
        .join("src")
        .join("server")
        .join("module_aliases.json");
    let disabled_path = alphagsm_root.join("disabled_servers.conf");

    let alias_payload = load_alias_payload(&alias_path).map_err(|error| error.to_string())?;
    let canonical_modules =
        discover_canonical_modules(&gamemodule_dir, &alias_payload.namespace_defaults)
            .map_err(|error| error.to_string())?;
    let disabled = load_disabled_modules(&disabled_path).map_err(|error| error.to_string())?;
    Ok(module_rows(canonical_modules, &alias_payload.aliases, &disabled, &HashMap::new()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BinaryCatalog {
    modules: Vec<String>,
    aliases: HashMap<String, String>,
    disabled: HashMap<String, String>,
    install_platforms: HashMap<String, Vec<String>>,
}

fn module_rows(
    canonical_modules: Vec<String>,
    aliases: &HashMap<String, String>,
    disabled: &HashMap<String, String>,
    platforms: &HashMap<String, Vec<String>>,
) -> Vec<LocalGameModule> {
    let reverse_aliases = build_reverse_aliases(aliases);
    canonical_modules
        .into_iter()
        .map(|module_id| LocalGameModule {
            display_name: format_display_name(&module_id),
            namespace: module_id
                .split_once('.')
                .map(|(namespace, _)| namespace.to_string()),
            aliases: reverse_aliases.get(&module_id).cloned().unwrap_or_default(),
            supported: !disabled.contains_key(&module_id),
            disabled_reason: disabled.get(&module_id).cloned(),
            install_platforms: platforms.get(&module_id).cloned(),
            id: module_id,
        })
        .collect()
}

/// Read a known installer constraint from this installation's source without importing
/// game modules. Runtime container support does not move the SteamCMD installer off-host.
/// Unrecognized or dynamic declarations stay unknown rather than becoming support claims.
pub(crate) fn local_module_install_platforms(context: &DiscoveryContext, module_id: &str) -> Option<Vec<String>> {
    if !module_id.split('.').all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')) {
        return None;
    }
    let root = resolve_config_paths(context).alphagsm_root?;
    let module_path = module_id.split('.').fold(root.join("src/gamemodules"), |path, part| path.join(part));
    let sources = [module_path.with_extension("py"), module_path.join("__init__.py"), module_path.join("main.py")];
    let imports_steamcmd = regex::Regex::new(r"(?m)^(?:import\s+utils\.steamcmd\b|from\s+utils\s+import\s+steamcmd\b|from\s+utils\.steamcmd\s+import\b)").ok()?;
    if !sources.iter().filter_map(|path| fs::read_to_string(path).ok()).any(|source| imports_steamcmd.is_match(&source)) {
        return None;
    }
    let helper = fs::read_to_string(root.join("src/utils/steamcmd.py")).ok()?;
    let install_body = helper.split("def install_steamcmd():").nth(1)?.split("\ndef ").next()?;
    let rejects_non_linux = regex::Regex::new(r#"(?m)^[ \t]+if\s+PLATFORM\s*!=\s*["']linux["']:\s*\n[ \t]+raise\s+RuntimeError\("#).ok()?;
    rejects_non_linux.is_match(install_body).then(|| vec!["linux".to_string()])
}

fn load_alias_payload(path: &Path) -> io::Result<ModuleAliasPayload> {
    let raw = fs::read_to_string(path)?;
    serde_json::from_str(&raw)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error.to_string()))
}

fn discover_canonical_modules(
    gamemodule_dir: &Path,
    namespace_defaults: &HashMap<String, String>,
) -> io::Result<Vec<String>> {
    let namespace_modules: BTreeSet<String> = namespace_defaults.keys().cloned().collect();
    let package_modules = collect_package_modules(gamemodule_dir, &namespace_modules)?;
    let mut names = BTreeSet::new();
    let mut python_files = Vec::new();
    collect_python_files(gamemodule_dir, &mut python_files)?;

    for path in python_files {
        let relative = path
            .strip_prefix(gamemodule_dir)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error.to_string()))?;

        let module_name =
            if relative.file_name().and_then(|name| name.to_str()) == Some("__init__.py") {
                let parent = relative.parent();
                let module_name = path_parts_to_module_name(parent);
                if module_name.is_empty() || namespace_modules.contains(&module_name) {
                    continue;
                }
                if package_modules.iter().any(|package_name| {
                    package_name != &module_name
                        && module_name.starts_with(&(package_name.clone() + "."))
                }) {
                    continue;
                }
                module_name
            } else {
                let relative_parts: Vec<String> = relative
                    .iter()
                    .map(|part| part.to_string_lossy().into_owned())
                    .collect();
                if relative.file_stem().and_then(|stem| stem.to_str()) == Some("main")
                    && relative_parts.len() == 2
                {
                    continue;
                }
                let module_name =
                    path_parts_to_module_name(Some(relative.with_extension("").as_path()));
                if package_modules.iter().any(|package_name| {
                    module_name == *package_name
                        || module_name.starts_with(&(package_name.clone() + "."))
                }) {
                    continue;
                }
                module_name
            };

        if HELPER_MODULES.contains(&module_name.as_str()) {
            continue;
        }

        let source = fs::read_to_string(&path)?;
        if source.contains("ALIAS_TARGET =") {
            continue;
        }

        names.insert(module_name);
    }

    Ok(names.into_iter().collect())
}

fn collect_package_modules(
    gamemodule_dir: &Path,
    namespace_modules: &BTreeSet<String>,
) -> io::Result<BTreeSet<String>> {
    let mut init_files = Vec::new();
    collect_matching_files(gamemodule_dir, "__init__.py", &mut init_files)?;
    let mut package_modules = BTreeSet::new();

    for path in init_files {
        let relative = path
            .strip_prefix(gamemodule_dir)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error.to_string()))?;
        let module_name = path_parts_to_module_name(relative.parent());
        if module_name.is_empty() || namespace_modules.contains(&module_name) {
            continue;
        }
        package_modules.insert(module_name);
    }

    Ok(package_modules)
}

fn collect_python_files(root: &Path, results: &mut Vec<PathBuf>) -> io::Result<()> {
    if !root.is_dir() {
        return Ok(());
    }

    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_dir() {
            collect_python_files(&path, results)?;
            continue;
        }

        if path.extension().and_then(|extension| extension.to_str()) == Some("py") {
            results.push(path);
        }
    }

    Ok(())
}

fn collect_matching_files(
    root: &Path,
    filename: &str,
    results: &mut Vec<PathBuf>,
) -> io::Result<()> {
    if !root.is_dir() {
        return Ok(());
    }

    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_dir() {
            collect_matching_files(&path, filename, results)?;
            continue;
        }

        if path.file_name().and_then(|name| name.to_str()) == Some(filename) {
            results.push(path);
        }
    }

    Ok(())
}

fn path_parts_to_module_name(path: Option<&Path>) -> String {
    match path {
        Some(path) => path
            .iter()
            .map(|part| part.to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("."),
        None => String::new(),
    }
}

fn load_disabled_modules(path: &Path) -> io::Result<HashMap<String, String>> {
    let mut disabled = HashMap::new();
    if !path.is_file() {
        return Ok(disabled);
    }

    let raw = fs::read_to_string(path)?;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }

        let mut parts = trimmed.splitn(2, '\t');
        let module_id = parts.next().unwrap_or_default().trim();
        if module_id.is_empty() {
            continue;
        }

        let reason = parts
            .next()
            .map(str::trim)
            .filter(|entry| !entry.is_empty())
            .unwrap_or("No reason given");
        disabled.insert(module_id.to_string(), reason.to_string());
    }

    Ok(disabled)
}

fn build_reverse_aliases(aliases: &HashMap<String, String>) -> HashMap<String, Vec<String>> {
    let mut reverse = HashMap::<String, Vec<String>>::new();
    for (alias, canonical) in aliases {
        reverse
            .entry(canonical.clone())
            .or_default()
            .push(alias.clone());
    }

    for values in reverse.values_mut() {
        values.sort();
    }

    reverse
}

fn format_display_name(module_id: &str) -> String {
    module_id
        .split('.')
        .map(|segment| {
            let segment = segment.strip_suffix("server").unwrap_or(segment);
            segment
                .split(['_', '-'])
                .filter(|part| !part.is_empty())
                .map(|part| {
                    let mut chars = part.chars();
                    match chars.next() {
                        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                        None => String::new(),
                    }
                })
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect::<Vec<_>>()
        .join(" / ")
}

#[cfg(test)]
mod tests {
    use super::{build_reverse_aliases, format_display_name, load_disabled_modules};
    use std::collections::HashMap;
    use std::fs;

    #[test]
    fn formats_display_names_from_module_ids() {
        assert_eq!(
            format_display_name("minecraft.vanilla"),
            "Minecraft / Vanilla"
        );
        assert_eq!(format_display_name("tf2"), "Tf2");
    }

    #[test]
    fn parses_disabled_modules_file() {
        let path =
            std::env::temp_dir().join(format!("alphagsm-disabled-{}.conf", std::process::id()));
        fs::write(
            &path,
            "tf2\tBroken download\n# comment\ncs2\tRequires auth\n",
        )
        .expect("failed to write disabled list");

        let disabled = load_disabled_modules(&path).expect("failed to load disabled modules");
        assert_eq!(disabled.get("tf2"), Some(&"Broken download".to_string()));
        assert_eq!(disabled.get("cs2"), Some(&"Requires auth".to_string()));

        let _ = fs::remove_file(path);
    }

    #[test]
    fn builds_reverse_aliases() {
        let aliases = HashMap::from([
            ("tf".to_string(), "tf2".to_string()),
            ("teamfortress2".to_string(), "tf2".to_string()),
        ]);
        let reverse = build_reverse_aliases(&aliases);
        assert_eq!(reverse.get("tf2").map(|aliases| aliases.len()), Some(2));
    }
}
