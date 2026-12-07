use serde::Serialize;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread,
    time::Duration,
};
use tauri::Manager;
use tauri_plugin_shell::ShellExt;

fn storage_instance_key(path: &Path) -> String {
    let path_text = path.to_string_lossy();
    let normalized = if cfg!(windows) { path_text.to_lowercase() } else { path_text.to_string() };
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in normalized.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn directory_has_entries(path: &Path) -> bool {
    fs::read_dir(path)
        .map(|mut entries| entries.next().is_some())
        .unwrap_or(false)
}

fn node_compatible_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let value = path.as_os_str().to_string_lossy();
        if let Some(unc_path) = value.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{unc_path}"));
        }
        if let Some(path) = value.strip_prefix(r"\\?\") {
            let path = Path::new(path);
            if path.is_absolute() {
                return path.to_path_buf();
            }
        }
    }

    path.to_path_buf()
}

fn resolve_app_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Could not resolve application data directory: {error}"))?;

    if let Some(parent) = app_data.parent() {
        let legacy_app_data = parent.join("com.kovastudio.app");
        if legacy_app_data.is_dir()
            && directory_has_entries(&legacy_app_data)
            && !directory_has_entries(&app_data)
        {
            return Ok(legacy_app_data);
        }
    }

    Ok(app_data)
}

struct BackendRuntime {
    url: String,
    session_token: Option<String>,
    child: Mutex<Option<Child>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPathsInfo {
    pub models_dir: String,
    pub bin_dir: String,
    pub sidecar_ready: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuProbeResult {
    pub backend: String,
    pub details: String,
}

#[tauri::command]
fn get_app_paths(app: tauri::AppHandle) -> Result<AppPathsInfo, String> {
    let app_data = resolve_app_data_dir(&app)?;
    let models_dir = app_data.join("models");
    let bin_dir = app_data.join("bin");

    fs::create_dir_all(&models_dir)
        .map_err(|error| format!("Could not create models directory: {error}"))?;
    fs::create_dir_all(&bin_dir)
        .map_err(|error| format!("Could not create binaries directory: {error}"))?;

    let sidecar_ready = app.shell().sidecar("llama-server").is_ok();

    Ok(AppPathsInfo {
        models_dir: models_dir.to_string_lossy().to_string(),
        bin_dir: bin_dir.to_string_lossy().to_string(),
        sidecar_ready,
    })
}

#[tauri::command]
fn get_backend_url(state: tauri::State<'_, BackendRuntime>) -> String {
    state.url.clone()
}

#[tauri::command]
fn get_backend_session_token(state: tauri::State<'_, BackendRuntime>) -> Option<String> {
    state.session_token.clone()
}

fn create_backend_session_token() -> Result<String, String> {
    let mut bytes = [0_u8; 32];
    getrandom::getrandom(&mut bytes)
        .map_err(|error| format!("Could not generate backend session token: {error}"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn start_backend(app: &tauri::AppHandle) -> Result<BackendRuntime, String> {
    if cfg!(debug_assertions) {
        return Ok(BackendRuntime {
            url: "http://127.0.0.1:3000".to_string(),
            session_token: None,
            child: Mutex::new(None),
        });
    }

    start_packaged_backend(app)
}

fn find_packaged_resources(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    let mut errors = Vec::new();

    match app.path().resource_dir() {
        Ok(resource_dir) => candidates.push(resource_dir),
        Err(error) => errors.push(format!("Could not resolve application resources: {error}")),
    }

    match std::env::current_exe() {
        Ok(executable) => match executable.parent() {
            Some(directory) => candidates.push(directory.to_path_buf()),
            None => errors.push(format!(
                "Could not resolve the application directory from {}",
                executable.display()
            )),
        },
        Err(error) => errors.push(format!(
            "Could not resolve the application executable: {error}"
        )),
    }

    candidates
        .iter()
        .find(|directory| {
            directory.join("node.exe").is_file() && directory.join("backend.cjs").is_file()
        })
        .cloned()
        .ok_or_else(|| {
            let searched = candidates
                .iter()
                .map(|directory| directory.display().to_string())
                .collect::<Vec<_>>()
                .join("; ");
            let details = errors.join("; ");
            format!("Packaged backend resources are missing. Searched: {searched}. {details}")
        })
}

fn start_packaged_backend(app: &tauri::AppHandle) -> Result<BackendRuntime, String> {
    let resource_dir = find_packaged_resources(app)?;
    let node = node_compatible_path(&resource_dir.join("node.exe"));
    let node_resource_dir = node_compatible_path(&resource_dir);
    let backend = node_compatible_path(&resource_dir.join("backend.cjs"));

    let session_token = create_backend_session_token()?;
    let app_data = resolve_app_data_dir(app)?;
    let node_app_data = node_compatible_path(&app_data);
    fs::create_dir_all(&app_data)
        .map_err(|error| format!("Could not create application data directory: {error}"))?;
    let user_home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| app_data.clone());
    let executable_path = std::env::current_exe().unwrap_or_else(|_| app_data.join("OneCoreAI.exe"));
    let instance_key = storage_instance_key(&executable_path);
    let instance_app_data = app_data.join("instances").join(&instance_key);
    fs::create_dir_all(&instance_app_data)
        .map_err(|error| format!("Could not create instance configuration directory: {error}"))?;
    let data_root = node_compatible_path(
        &user_home.join("OneCore_AI").join("instances").join(&instance_key).join("DATA"),
    );
    let storage_config = node_compatible_path(&instance_app_data.join("storage-location.json"));
    let log_path = app_data.join("backend.log");
    let mut log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|error| format!("Could not open backend log {}: {error}", log_path.display()))?;
    writeln!(
        log,
        "Starting packaged backend: node={} script={} cwd={}",
        node.display(),
        backend.display(),
        app_data.display()
    )
    .map_err(|error| {
        format!(
            "Could not write backend startup details to {}: {error}",
            log_path.display()
        )
    })?;

    let mut last_error = String::new();
    for _ in 0..5 {
        let port = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|error| format!("Could not reserve a local API port: {error}"))?
            .local_addr()
            .map_err(|error| format!("Could not read the local API port: {error}"))?
            .port();
        let stdout = log
            .try_clone()
            .map_err(|error| format!("Could not open backend log: {error}"))?;
        let stderr = log
            .try_clone()
            .map_err(|error| format!("Could not open backend log: {error}"))?;
        let mut command = Command::new(&node);
        command
            .arg("-e")
            .arg("require(process.env.ONECORE_BACKEND_SCRIPT)")
            .current_dir(&node_app_data)
            .env("NODE_ENV", "production")
            .env("ONECORE_BACKEND_ONLY", "true")
            .env("ONECORE_APP_ROOT", &node_resource_dir)
            .env("ONECORE_BACKEND_SCRIPT", &backend)
            .env("ONECORE_DATA_DIR", &data_root)
            .env("ONECORE_LEGACY_HOME", &node_app_data)
            .env("ONECORE_STORAGE_CONFIG", &storage_config)
            .env("ONECORE_API_TOKEN", &session_token)
            .env("HOST", "127.0.0.1")
            .env("PORT", port.to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::from(stdout))
            .stderr(Stdio::from(stderr));
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command
            .spawn()
            .map_err(|error| format!("Could not start the bundled Node backend: {error}"))?;

        match wait_for_backend(&mut child, port) {
            Ok(()) => {
                return Ok(BackendRuntime {
                    url: format!("http://127.0.0.1:{port}"),
                    session_token: Some(session_token),
                    child: Mutex::new(Some(child)),
                });
            }

            Err(error) => {
                last_error = error;
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    Err(format!(
        "Local API did not start after 5 attempts: {last_error}. See {}",
        log_path.display()
    ))
}

fn wait_for_backend(child: &mut Child, port: u16) -> Result<(), String> {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    for _ in 0..50 {
        if let Some(status) = child
            .try_wait()
            .map_err(|error| format!("Could not check the backend process: {error}"))?
        {
            return Err(format!("Backend process exited with status {status}"));
        }
        if TcpStream::connect_timeout(&address, Duration::from_millis(100)).is_ok() {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(100));
    }

    Err("Timed out waiting for the local API to start".to_string())
}

#[tauri::command]
fn detect_gpu_backend() -> GpuProbeResult {
    #[cfg(target_os = "windows")]
    {
        if let Ok(output) = std::process::Command::new("nvidia-smi")
            .args(["--query-gpu=name,memory.total", "--format=csv,noheader"])
            .output()
        {
            if output.status.success() {
                let info = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if !info.is_empty() {
                    return GpuProbeResult {
                        backend: "cuda".to_string(),
                        details: info,
                    };
                }
            }
        }
        return GpuProbeResult {
            backend: "vulkan".to_string(),
            details: "Vulkan 1.3 (fallback to CPU AVX2)".to_string(),
        };
    }

    #[cfg(not(target_os = "windows"))]
    {
        GpuProbeResult {
            backend: "cpu".to_string(),
            details: "Host non-Windows runtime".to_string(),
        }
    }
}

fn stop_managed_llama_runtime(runtime: &BackendRuntime) {
    let Some(token) = runtime.session_token.as_deref() else {
        return;
    };
    let Some(port) = runtime
        .url
        .strip_prefix("http://127.0.0.1:")
        .and_then(|value| value.split('/').next())
        .and_then(|value| value.parse::<u16>().ok())
    else {
        return;
    };

    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_secs(2)) else {
        return;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(8)));
    let body = b"{\"approved\":true}";
    let request = format!(
        "POST /api/models/llama-cpp/stop HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: tauri://localhost\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return;
    }
    if stream.write_all(body).is_err() {
        return;
    }
    let mut response = Vec::new();
    let _ = stream.read_to_end(&mut response);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            get_app_paths,
            get_backend_url,
            get_backend_session_token,
            detect_gpu_backend
        ])
        .setup(|app| {
            let backend = start_backend(app.handle()).map_err(|error| {
                Box::new(std::io::Error::new(std::io::ErrorKind::Other, error))
                    as Box<dyn std::error::Error>
            })?;
            app.manage(backend);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building ONE CORE AI Tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(runtime) = app_handle.try_state::<BackendRuntime>() {
                    stop_managed_llama_runtime(&runtime);
                    if let Ok(mut child_slot) = runtime.child.lock() {
                        if let Some(mut child) = child_slot.take() {
                            let _ = child.kill();
                            let _ = child.wait();
                        }
                    }
                }
            }
        });
}

#[cfg(all(test, windows))]
mod tests {
    use super::node_compatible_path;
    use std::path::{Path, PathBuf};

    #[test]
    fn node_compatible_path_removes_windows_extended_prefixes() {
        assert_eq!(
            node_compatible_path(Path::new(r"\\?\C:\Program Files\ONE CORE AI\backend.cjs")),
            PathBuf::from(r"C:\Program Files\ONE CORE AI\backend.cjs")
        );
        assert_eq!(
            node_compatible_path(Path::new(r"\\?\UNC\server\share\backend.cjs")),
            PathBuf::from(r"\\server\share\backend.cjs")
        );
        assert_eq!(
            node_compatible_path(Path::new(r"C:\Program Files\ONE CORE AI\backend.cjs")),
            PathBuf::from(r"C:\Program Files\ONE CORE AI\backend.cjs")
        );
    }
}
