#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod alphagsm;
mod commands;
#[cfg(target_os = "linux")]
mod linux_webview;
#[cfg(any(windows, test))]
mod webview_automation;
use tauri::Manager;

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--release-format-receipt") {
        let bundle = tauri::utils::platform::bundle_type().map(|kind| kind.to_string());
        let target = commands::desktop_update_policy::exact_target(
            std::env::consts::OS, std::env::consts::ARCH, bundle.as_deref());
        println!("{}", serde_json::json!({"bundleType": bundle, "updaterTarget": target}));
        return;
    }
    #[cfg(target_os = "linux")]
    linux_webview::configure();
    #[allow(unused_mut)]
    let mut context = tauri::generate_context!();
    #[cfg(windows)]
    webview_automation::apply(context.config_mut());
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(commands::desktop_updates::DesktopUpdater::default())
        .setup(|app| {
            alphagsm::runtime_paths::set_app_resource_dir(app.path().resource_dir()?);
            Ok(())
        })
        .manage(alphagsm::console_session::ConsoleSessionManager::default())
        .manage(alphagsm::ssh_session::SshConsoleSession::default())
        .invoke_handler(tauri::generate_handler![
            commands::control_access::list_control_profiles,
            commands::control_access::import_control_profile,
            commands::control_access::remove_control_profile,
            commands::control_access::request_control_access,
            commands::desktop_updates::desktop_update_status,
            commands::desktop_updates::open_desktop_release_page,
            commands::desktop_updates::check_desktop_update,
            commands::desktop_updates::download_desktop_update,
            commands::desktop_updates::install_desktop_update,
            commands::auth::read_remote_auth_session,
            commands::auth::write_remote_auth_session,
            commands::auth::login_sector_alpha,
            commands::auth::logout_sector_alpha,
            commands::auth::read_sector_alpha_status,
            commands::remote_http::remote_http_request,
            commands::remote_http::read_controller_base_url,
            commands::remote_http::write_controller_base_url,
            commands::local_env::discover_local_environment,
            commands::docker_status::inspect_docker_status,
            commands::installation_folders::get_installation_folder,
            commands::installation_folders::save_installation_folder,
            commands::local_env::inspect_local_setup,
            alphagsm::game_requirements::inspect_local_game_requirements,
            commands::server_installation::inspect_local_server_installation,
            commands::first_start::inspect_local_first_start,
            commands::first_start::start_local_world_streaming,
            alphagsm::windows_docker::inspect_windows_docker_setup,
            alphagsm::windows_terraria::inspect_windows_terraria_setup,
            alphagsm::windows_terraria::install_windows_terraria_prerequisite,
            commands::local_env::install_local_alphagsm_command,
            commands::setup::setup_local_alphagsm_streaming,
            commands::guided_state::load_guided_state,
            commands::guided_state::save_guided_state,
            commands::setup_actions::open_local_setup_action,
            commands::job_state::get_local_job_state,
            commands::config::read_local_config,
            commands::config::write_local_config,
            commands::server::read_local_server_details,
            commands::server::inspect_local_server_connection,
            commands::server_telemetry::inspect_server_telemetry,
            commands::folder_picker::choose_installation_folder,
            commands::server::read_local_server_files,
            commands::server::read_local_server_file_content,
            commands::server::create_local_server_directory,
            commands::server::create_local_server_file,
            commands::server::update_local_server_file,
            commands::server::upload_local_server_file,
            commands::server::delete_local_server_path,
            commands::server::move_local_server_path,
            commands::server::archive_local_server_path,
            commands::server::extract_local_server_archive,
            commands::server::connect_local_server_console,
            commands::server::local_server_console_ready,
            commands::server::send_local_server_console_input,
            commands::server::resize_local_server_console_session,
            commands::server::close_local_server_console_session,
            commands::server::list_local_game_modules_command,
            commands::server::create_local_server_command,
            commands::server::read_local_server_settings_command,
            commands::server::write_local_server_setting_command,
            commands::server::read_local_server_module_commands_command,
            commands::server::run_local_server_module_command_command,
            commands::server::read_local_server_mod_state_command,
            commands::server::read_local_server_activity,
            commands::server::read_local_server_schedules,
            commands::server::create_local_server_schedule,
            commands::server::set_local_server_schedule_enabled,
            commands::server::delete_local_server_schedule,
            commands::server::remove_local_server_desired_mod_command,
            commands::server::run_local_server_command,
            commands::jobs::run_local_server_job,
            commands::jobs::cancel_local_job,
            commands::jobs::run_local_server_job_streaming,
            commands::jobs::list_local_server_backup_archives,
            commands::jobs::create_local_server_streaming,
            commands::jobs::setup_local_server_streaming,
            commands::ssh_nodes::list_ssh_nodes,
            commands::ssh_nodes::save_ssh_node,
            commands::ssh_nodes::delete_ssh_node,
            commands::ssh_nodes::trust_ssh_host_key,
            commands::ssh_nodes::read_ssh_host_key,
            commands::ssh_nodes::read_ssh_host_key_change,
            commands::ssh_nodes::replace_ssh_host_key,
            commands::ssh_nodes::test_ssh_node,
            commands::ssh_nodes::list_ssh_node_servers,
            commands::ssh_nodes::list_ssh_game_modules,
            commands::ssh_nodes::create_ssh_server_streaming,
            commands::ssh_nodes::setup_ssh_server_streaming,
            commands::ssh_nodes::run_ssh_server_command,
            commands::ssh_nodes::cancel_ssh_job,
            commands::ssh_nodes::run_ssh_server_job_streaming,
            commands::ssh_nodes::connect_ssh_server_console,
            commands::ssh_nodes::send_ssh_server_console_input,
            commands::ssh_nodes::close_ssh_server_console_session,
            commands::ssh_nodes::start_ssh_node_forward,
            commands::ssh_nodes::stop_ssh_node_forward
        ])
        .run(context)
        .expect("error while running alphagsm-desktop");
}
