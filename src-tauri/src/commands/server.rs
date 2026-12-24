use crate::alphagsm::actions::{run_server_command, LocalServerCommandResult};
use crate::alphagsm::activity::{
    read_local_server_activity as read_local_server_activity_records, LocalServerActivityRecord,
};
use crate::alphagsm::catalog::{list_local_game_modules, LocalGameModule};
use crate::alphagsm::console_session::{
    close_console_session, console_ready, resize_console_session, send_console_session_input,
    start_console_session, ConsoleLaunchResult, ConsoleSessionManager,
};
use crate::alphagsm::create::{create_local_server, CreateLocalServerResult};
use crate::alphagsm::mod_state::{
    read_local_server_mod_state, remove_local_server_desired_mod, LocalServerModState,
};
use crate::alphagsm::module_commands::{
    read_local_server_module_commands, run_local_server_module_command,
    LocalServerModuleCommandResult, LocalServerModuleCommandsPayload,
};
use crate::alphagsm::schedules::{
    create_local_server_schedule as create_local_schedule_record,
    delete_local_server_schedule as delete_local_schedule_record,
    read_local_server_schedules as read_local_schedule_records,
    set_local_server_schedule_enabled as set_local_schedule_enabled_state,
    LocalServerScheduleMutationResult, LocalServerScheduleRecord,
};
use crate::alphagsm::server_details::{read_server_details, LocalServerDetails};
use crate::alphagsm::server_files::{
    archive_server_path, create_server_directory, create_server_file, delete_server_path,
    extract_server_archive, move_server_path, read_server_file_content, read_server_files,
    update_server_file, upload_server_file, LocalServerFileContent, LocalServerFileListing,
    LocalServerFileOperationResult,
};
use crate::alphagsm::settings::{
    read_local_server_settings, write_local_server_setting, LocalServerSettingUpdateResult,
    LocalServerSettingsPayload,
};

#[tauri::command]
pub async fn read_local_server_details(path: String) -> Result<LocalServerDetails, String> {
    super::blocking(move || {
        read_server_details(std::path::Path::new(&path)).map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn read_local_server_files(
    root_path: String,
    relative_path: Option<String>,
) -> Result<LocalServerFileListing, String> {
    super::blocking(move || {
        read_server_files(std::path::Path::new(&root_path), relative_path.as_deref())
            .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn read_local_server_file_content(
    root_path: String,
    relative_path: String,
) -> Result<LocalServerFileContent, String> {
    super::blocking(move || {
        read_server_file_content(std::path::Path::new(&root_path), &relative_path)
            .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn create_local_server_directory(
    root_path: String,
    parent_path: Option<String>,
    name: String,
) -> Result<LocalServerFileOperationResult, String> {
    super::blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        create_server_directory(
            std::path::Path::new(&root_path),
            parent_path.as_deref(),
            &name,
        )
        .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn create_local_server_file(
    root_path: String,
    relative_path: String,
    content: String,
) -> Result<LocalServerFileOperationResult, String> {
    super::blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        create_server_file(std::path::Path::new(&root_path), &relative_path, &content)
            .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn update_local_server_file(
    root_path: String,
    relative_path: String,
    content: String,
) -> Result<LocalServerFileOperationResult, String> {
    super::blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        update_server_file(std::path::Path::new(&root_path), &relative_path, &content)
            .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn upload_local_server_file(
    root_path: String,
    target_path: Option<String>,
    file_name: String,
    content: String,
) -> Result<LocalServerFileOperationResult, String> {
    super::blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        upload_server_file(
            std::path::Path::new(&root_path),
            target_path.as_deref(),
            &file_name,
            &content,
        )
        .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn delete_local_server_path(
    root_path: String,
    relative_path: String,
) -> Result<LocalServerFileOperationResult, String> {
    super::blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        delete_server_path(std::path::Path::new(&root_path), &relative_path)
            .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn move_local_server_path(
    root_path: String,
    source_path: String,
    destination_path: String,
) -> Result<LocalServerFileOperationResult, String> {
    super::blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        move_server_path(
            std::path::Path::new(&root_path),
            &source_path,
            &destination_path,
        )
        .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn archive_local_server_path(
    root_path: String,
    source_path: String,
    destination_path: String,
) -> Result<LocalServerFileOperationResult, String> {
    super::blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        archive_server_path(
            std::path::Path::new(&root_path),
            &source_path,
            &destination_path,
        )
        .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn extract_local_server_archive(
    root_path: String,
    archive_path: String,
    destination_path: Option<String>,
) -> Result<LocalServerFileOperationResult, String> {
    super::blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        extract_server_archive(
            std::path::Path::new(&root_path),
            &archive_path,
            destination_path.as_deref(),
        )
        .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub fn connect_local_server_console(
    server_id: String,
    app: tauri::AppHandle,
    sessions: tauri::State<ConsoleSessionManager>,
) -> Result<ConsoleLaunchResult, String> {
    start_console_session(&server_id, &app, sessions.inner())
}

/// The view calls this once its console listeners are registered; output and exit that
/// arrived earlier are delivered then.
#[tauri::command]
pub async fn local_server_console_ready(
    session_id: String,
    app: tauri::AppHandle,
    sessions: tauri::State<'_, ConsoleSessionManager>,
) -> Result<(), String> {
    let sessions = sessions.inner().clone();
    super::blocking(move || console_ready(&app, &sessions, &session_id)).await
}

#[tauri::command]
pub fn send_local_server_console_input(
    session_id: String,
    input: String,
    sessions: tauri::State<ConsoleSessionManager>,
) -> Result<(), String> {
    send_console_session_input(sessions.inner(), &session_id, &input)
}

#[tauri::command]
pub fn resize_local_server_console_session(
    session_id: String,
    cols: u16,
    rows: u16,
    sessions: tauri::State<ConsoleSessionManager>,
) -> Result<(), String> {
    resize_console_session(sessions.inner(), &session_id, cols, rows)
}

#[tauri::command]
pub fn close_local_server_console_session(
    session_id: String,
    app: tauri::AppHandle,
    sessions: tauri::State<ConsoleSessionManager>,
) -> Result<(), String> {
    close_console_session(&app, sessions.inner(), &session_id)
}

#[tauri::command]
pub async fn list_local_game_modules_command() -> Result<Vec<LocalGameModule>, String> {
    super::blocking(move || {
        list_local_game_modules()
    })
    .await
}

#[tauri::command]
pub async fn create_local_server_command(
    app: tauri::AppHandle,
    server_id: String,
    module_id: String,
    run_setup: bool,
    install_directory: Option<String>,
) -> Result<CreateLocalServerResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = if install_directory.is_none() { super::installation_folders::folder_for_target(&app, None)? } else { String::new() };
        let directory = crate::alphagsm::installation_folders::installation_directory(&root, &server_id, install_directory.as_deref(), false)?;
        create_local_server(&server_id, &module_id, run_setup, &directory)
    }).await.map_err(|_| "The server creation task could not finish.".to_string())?
}

#[tauri::command]
pub async fn read_local_server_settings_command(
    server_id: String,
) -> Result<LocalServerSettingsPayload, String> {
    super::blocking(move || {
        read_local_server_settings(&server_id)
    })
    .await
}

#[tauri::command]
pub async fn write_local_server_setting_command(
    server_id: String,
    key: String,
    value: String,
) -> Result<LocalServerSettingUpdateResult, String> {
    super::blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        write_local_server_setting(&server_id, &key, &value)
    })
    .await
}

#[tauri::command]
pub async fn read_local_server_module_commands_command(
    server_id: String,
) -> Result<LocalServerModuleCommandsPayload, String> {
    super::blocking(move || {
        read_local_server_module_commands(&server_id)
    })
    .await
}

#[tauri::command]
pub async fn run_local_server_module_command_command(
    server_id: String,
    command: String,
    args: Vec<String>,
) -> Result<LocalServerModuleCommandResult, String> {
    super::blocking(move || {
        run_local_server_module_command(&server_id, &command, &args)
    })
    .await
}

#[tauri::command]
pub async fn read_local_server_mod_state_command(
    server_id: String,
) -> Result<LocalServerModState, String> {
    super::blocking(move || {
        read_local_server_mod_state(&server_id)
    })
    .await
}

#[tauri::command]
pub async fn read_local_server_activity(
    server_id: String,
) -> Result<Vec<LocalServerActivityRecord>, String> {
    super::blocking(move || {
        read_local_server_activity_records(&server_id)
    })
    .await
}

#[tauri::command]
pub async fn read_local_server_schedules(
    server_id: String,
) -> Result<Vec<LocalServerScheduleRecord>, String> {
    super::blocking(move || {
        read_local_schedule_records(&server_id)
    })
    .await
}

#[tauri::command]
pub async fn create_local_server_schedule(
    server_id: String,
    name: String,
    action: String,
    cadence: String,
    command: Option<String>,
) -> Result<LocalServerScheduleRecord, String> {
    super::blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        create_local_schedule_record(&server_id, &name, &action, &cadence, command.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn set_local_server_schedule_enabled(
    server_id: String,
    schedule_id: String,
    enabled: bool,
) -> Result<LocalServerScheduleRecord, String> {
    super::blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        set_local_schedule_enabled_state(&server_id, &schedule_id, enabled)
    })
    .await
}

#[tauri::command]
pub async fn delete_local_server_schedule(
    server_id: String,
    schedule_id: String,
) -> Result<LocalServerScheduleMutationResult, String> {
    super::blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        delete_local_schedule_record(&server_id, &schedule_id)
    })
    .await
}

#[tauri::command]
pub async fn remove_local_server_desired_mod_command(
    server_id: String,
    source: String,
    index: usize,
) -> Result<LocalServerModState, String> {
    super::blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        remove_local_server_desired_mod(&server_id, &source, index)
    })
    .await
}

#[tauri::command]
pub async fn run_local_server_command(
    server_id: String,
    command: String,
    input: Option<String>,
    lines: Option<u32>,
) -> Result<LocalServerCommandResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        run_server_command(&server_id, &command, input.as_deref(), lines)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn inspect_local_server_connection(server_id: String) -> Result<crate::alphagsm::server_connection::ServerConnectionReport, String> {
    tauri::async_runtime::spawn_blocking(move || crate::alphagsm::server_connection::inspect_local_server_connection(&server_id))
        .await.map_err(|error| error.to_string())?
}
