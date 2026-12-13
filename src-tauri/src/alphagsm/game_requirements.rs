use super::discovery::{resolve_config_paths, DiscoveryContext};
use super::runtime_paths::{
    configure_managed_command, resolve_support_script, resolve_venv_python,
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::{Command, Stdio};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum GameSetupFieldKey {
    Port,
    Directory,
    Version,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum GameSetupValueType {
    Integer,
    String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum GameSetupAgreement {
    MinecraftEula,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GameSetupField {
    pub key: GameSetupFieldKey,
    pub label: String,
    pub description: String,
    pub value_type: GameSetupValueType,
    pub required: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GameRequirementDeclaration {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub details: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalGameRequirements {
    pub module_id: String,
    pub requirements_known: bool,
    pub fields: Vec<GameSetupField>,
    pub unsupported_inputs: Vec<String>,
    pub requires_manual_setup: bool,
    pub agreement: Option<GameSetupAgreement>,
    pub directory_requires_port: bool,
    #[serde(default)]
    pub declarations: Vec<GameRequirementDeclaration>,
}

// This intentionally cannot accept arbitrary flags, account names, passwords or
// tokens. Setup choices remain transient and never enter job/draft records.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameSetupValues {
    pub port: Option<u16>,
    pub directory: Option<String>,
    pub version: Option<String>,
}

#[tauri::command]
pub async fn inspect_local_game_requirements(
    module_id: String,
) -> Result<LocalGameRequirements, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let context = DiscoveryContext::from_system()
            .map_err(|_| "This computer could not be inspected.".to_string())?;
        inspect_with_context(&context, &module_id)
    })
    .await
    .map_err(|_| "Game setup choices could not be read.".to_string())?
}

pub fn inspect_with_context(
    context: &DiscoveryContext,
    module_id: &str,
) -> Result<LocalGameRequirements, String> {
    let root = resolve_config_paths(context)
        .alphagsm_root
        .ok_or("Server software is unavailable.")?;
    let python =
        resolve_venv_python(context, &root).ok_or("The game setup reader is unavailable.")?;
    let helper = resolve_support_script(context, "game_requirements_helper.py")
        .ok_or("The game setup reader is unavailable.")?;
    let mut command = Command::new(python);
    configure_managed_command(&mut command, context, &root);
    let output = command
        .env("ALPHAGSM_ROOT", root)
        .arg(helper)
        .arg(module_id)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|_| "Game setup choices could not be read.".to_string())?;
    if !output.status.success() {
        return Err(
            "Game setup choices could not be read. Check this computer's server software.".into(),
        );
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|_| "The game returned unsupported setup metadata.".to_string())
}

pub fn local_game_setup_args(
    context: &DiscoveryContext,
    module_id: &str,
    values: Option<GameSetupValues>,
) -> Result<Vec<String>, String> {
    let values = values.unwrap_or_default();
    if values.port.is_none() && values.directory.is_none() && values.version.is_none() {
        return Ok(vec![]);
    }
    let metadata = inspect_with_context(context, module_id)?;
    if metadata.module_id != module_id {
        return Err("The selected game changed. Check its setup choices again.".into());
    }
    validated_setup_args(&metadata, &values)
}

fn validated_setup_args(
    metadata: &LocalGameRequirements,
    values: &GameSetupValues,
) -> Result<Vec<String>, String> {
    let declared = |key| metadata.fields.iter().any(|field| field.key == key);
    let mut args = Vec::new();
    if let Some(port) = values.port {
        if port == 0 || !declared(GameSetupFieldKey::Port) {
            return Err("Choose a declared game port between 1 and 65535.".into());
        }
        args.push(port.to_string());
    }
    if let Some(directory) = &values.directory {
        if !declared(GameSetupFieldKey::Directory)
            || (metadata.directory_requires_port && values.port.is_none())
        {
            return Err("Enter a game port to use a custom installation folder.".into());
        }
        if !Path::new(directory).is_absolute()
            || directory.len() > 4096
            || directory.chars().any(char::is_control)
        {
            return Err("Choose an absolute installation folder on this computer.".into());
        }
        args.push(directory.clone());
    }
    if let Some(version) = &values.version {
        if !declared(GameSetupFieldKey::Version)
            || version.is_empty()
            || version.len() > 80
            || !version.as_bytes()[0].is_ascii_alphanumeric()
            || !version
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._+-".contains(&byte))
        {
            return Err("Use a game version containing letters, numbers, periods, underscores, plus signs or hyphens.".into());
        }
        args.extend(["--version".into(), version.clone()]);
    }
    Ok(args)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report() -> LocalGameRequirements {
        serde_json::from_value(serde_json::json!({
            "moduleId": "terraria.vanilla", "requirementsKnown": false,
            "fields": [
                {"key":"port","label":"Game port","description":"Port","valueType":"integer","required":false},
                {"key":"directory","label":"Installation folder","description":"Folder","valueType":"string","required":false},
                {"key":"version","label":"Game version","description":"Version","valueType":"string","required":false}
            ],
            "unsupportedInputs":["url"], "requiresManualSetup":false, "agreement":null, "directoryRequiresPort":true
        })).unwrap()
    }

    #[test]
    fn translates_only_declared_nonsecret_setup_values() {
        assert_eq!(
            validated_setup_args(
                &report(),
                &GameSetupValues {
                    port: Some(7788),
                    version: Some("1.4.5".into()),
                    ..Default::default()
                }
            )
            .unwrap(),
            vec!["7788", "--version", "1.4.5"]
        );
        assert!(validated_setup_args(&report(), &GameSetupValues::default())
            .unwrap()
            .is_empty());
    }

    #[test]
    fn rejects_undeclared_values_and_never_echoes_invalid_input() {
        let mut metadata = report();
        metadata
            .fields
            .retain(|field| field.key != GameSetupFieldKey::Version);
        assert!(validated_setup_args(
            &metadata,
            &GameSetupValues {
                version: Some("latest".into()),
                ..Default::default()
            }
        )
        .is_err());
        for value in [
            "--unsafe",
            "https://example.com/private?token=secret-marker",
            "secret-marker\n",
        ] {
            let error = validated_setup_args(
                &report(),
                &GameSetupValues {
                    version: Some(value.into()),
                    ..Default::default()
                },
            )
            .unwrap_err();
            assert!(!error.contains("secret-marker"));
        }
        assert!(validated_setup_args(
            &report(),
            &GameSetupValues {
                port: Some(0),
                ..Default::default()
            }
        )
        .is_err());
        assert!(
            serde_json::from_str::<GameSetupValues>(r#"{"password":"secret-marker"}"#).is_err()
        );
    }

    #[test]
    fn custom_directory_follows_explicit_port_and_requires_an_absolute_path() {
        let directory = std::env::temp_dir()
            .join("friday-game")
            .display()
            .to_string();
        let values = GameSetupValues {
            port: Some(7788),
            directory: Some(directory.clone()),
            version: None,
        };
        assert_eq!(
            validated_setup_args(&report(), &values).unwrap(),
            vec!["7788".to_string(), directory.clone()]
        );
        assert!(validated_setup_args(
            &report(),
            &GameSetupValues {
                port: None,
                directory: Some(directory),
                version: None
            }
        )
        .is_err());
        assert!(validated_setup_args(
            &report(),
            &GameSetupValues {
                directory: Some("relative-game".into()),
                ..values
            }
        )
        .is_err());
    }
}
