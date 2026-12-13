pub fn lock_server_operation(context: &super::discovery::DiscoveryContext, server_id: &str) -> Result<std::fs::File, String> {
    use sha2::{Digest, Sha256};
    let environment = crate::alphagsm::discovery::discover_local_environment_with_context(context).map_err(|e| e.to_string())?;
    let directory = std::path::Path::new(&environment.server_data_path).join(".desktop-operations");
    std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    let key = Sha256::digest(server_id.as_bytes()).iter().map(|b| format!("{b:02x}")).collect::<String>();
    let lock = std::fs::OpenOptions::new().read(true).write(true).create(true)
        .truncate(false).open(directory.join(key)).map_err(|e| e.to_string())?;
    lock.try_lock().map_err(|_| "An operation for this server is still active. Wait for it to finish before retrying.".to_string())?;
    // Streaming commands are noninteractive. Passing the lock as stdin keeps
    // the lock alive in the child after a Linux/macOS app crash as well.
    Ok(lock)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_operations_cannot_overlap_and_release_their_target_after_finishing() {
        let root = std::env::temp_dir().join(format!("alphagsm-operation-lock-{}-{}",
            std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&root).unwrap();
        let context = super::super::discovery::DiscoveryContext {
            current_dir: root.clone(), executable_dir: root.clone(), home_dir: root.clone(),
            local_app_data: Some(root.clone()), env_system_config: None, env_user_config: None, path_env: None,
        };
        let first = lock_server_operation(&context, "friday").unwrap();
        assert!(lock_server_operation(&context, "friday").is_err());
        let other = lock_server_operation(&context, "saturday").unwrap();
        drop(first);
        let retry = lock_server_operation(&context, "friday").unwrap();
        drop((other, retry));
        std::fs::remove_dir_all(root).unwrap();
    }
}
