#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use dirs::data_local_dir;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};
use tiny_http::{Header, Method, Response, Server, StatusCode};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FocusSession {
    id: String,
    goal: String,
    source: String,
    start_ts: i64,
    end_ts: i64,
    duration_minutes: u32,
    active: bool,
    ended_at: Option<i64>,
    completed: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ViolationRecord {
    id: String,
    timestamp: i64,
    reason: String,
    severity: String,
    details: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Directive {
    id: String,
    timestamp: i64,
    action: String,
    payload: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ExtensionStatus {
    last_seen: Option<i64>,
    last_event_type: Option<String>,
    extension_version: Option<String>,
    session_active: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GuardianConfig {
    admin_pin_hash: String,
    heartbeat_timeout_seconds: u64,
    auto_restore: bool,
}

impl Default for GuardianConfig {
    fn default() -> Self {
        Self {
            admin_pin_hash: String::new(),
            heartbeat_timeout_seconds: 120,
            auto_restore: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PersistedState {
    config: GuardianConfig,
    current_session: Option<FocusSession>,
    history: Vec<FocusSession>,
    violations: Vec<ViolationRecord>,
    directives: Vec<Directive>,
    extension_status: ExtensionStatus,
}

#[derive(Clone)]
struct SharedState {
    inner: Arc<Mutex<PersistedState>>,
    storage_path: PathBuf,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DashboardConfigSummary {
    admin_pin_configured: bool,
    heartbeat_timeout_seconds: u64,
    auto_restore: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DashboardResponse {
    session: Option<FocusSession>,
    history: Vec<FocusSession>,
    violations: Vec<ViolationRecord>,
    extension_online: bool,
    extension_last_seen: Option<i64>,
    watchdog_warning: Option<String>,
    config: DashboardConfigSummary,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CommandResult<T: Serialize> {
    ok: bool,
    data: Option<T>,
    error: Option<String>,
}

impl<T: Serialize> CommandResult<T> {
    fn ok(data: T) -> Self {
        Self {
            ok: true,
            data: Some(data),
            error: None,
        }
    }

    fn err(message: &str) -> Self {
        Self {
            ok: false,
            data: None,
            error: Some(message.to_string()),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartSessionRequest {
    duration_minutes: u32,
    goal: String,
    pin: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EndSessionRequest {
    pin: String,
    reason: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PinRequest {
    pin: String,
}

fn now_ms() -> i64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_else(|_| Duration::from_secs(0));
    now.as_millis() as i64
}

fn hash_pin(pin: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(pin.trim().as_bytes());
    format!("{:x}", hasher.finalize())
}

fn is_pin_valid(config: &GuardianConfig, incoming_pin: &str) -> bool {
    if config.admin_pin_hash.is_empty() {
        return false;
    }
    hash_pin(incoming_pin) == config.admin_pin_hash
}

fn push_violation(state: &mut PersistedState, reason: &str, severity: &str, details: Value) {
    state.violations.insert(
        0,
        ViolationRecord {
            id: Uuid::new_v4().to_string(),
            timestamp: now_ms(),
            reason: reason.to_string(),
            severity: severity.to_string(),
            details,
        },
    );
    state.violations.truncate(1000);
}

fn has_recent_violation(state: &PersistedState, reason: &str, within_ms: i64) -> bool {
    let current = now_ms();
    state
        .violations
        .iter()
        .any(|entry| entry.reason == reason && current - entry.timestamp <= within_ms)
}

fn push_directive(state: &mut PersistedState, action: &str, payload: Value) {
    state.directives.push(Directive {
        id: Uuid::new_v4().to_string(),
        timestamp: now_ms(),
        action: action.to_string(),
        payload,
    });
    state.directives.truncate(200);
}

fn expire_session_if_needed(state: &mut PersistedState) {
    let Some(active) = state.current_session.clone() else {
        return;
    };

    if !active.active {
        state.current_session = None;
        return;
    }

    if now_ms() < active.end_ts {
        return;
    }

    let mut completed = active;
    completed.active = false;
    completed.ended_at = Some(now_ms());
    completed.completed = Some(true);

    state.history.insert(0, completed);
    state.history.truncate(1000);
    state.current_session = None;

    push_directive(
        state,
        "end_session",
        json!({
            "force": true,
            "reason": "expired"
        }),
    );
}

fn storage_file_path() -> PathBuf {
    let base = data_local_dir()
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("."));

    let dir = base.join("FocusGuardian");
    let _ = fs::create_dir_all(&dir);
    dir.join("state.json")
}

fn load_persisted(path: &Path) -> PersistedState {
    let content = fs::read_to_string(path).unwrap_or_default();
    if content.trim().is_empty() {
        return PersistedState::default();
    }
    serde_json::from_str::<PersistedState>(&content).unwrap_or_default()
}

fn save_snapshot(path: &Path, state: &PersistedState) {
    if let Ok(serialized) = serde_json::to_string_pretty(state) {
        let _ = fs::write(path, serialized);
    }
}

fn persist_state(shared: &SharedState) {
    if let Ok(guard) = shared.inner.lock() {
        let snapshot = guard.clone();
        drop(guard);
        save_snapshot(&shared.storage_path, &snapshot);
    }
}

fn extension_online(state: &PersistedState) -> bool {
    let Some(last_seen) = state.extension_status.last_seen else {
        return false;
    };

    let timeout_ms = state.config.heartbeat_timeout_seconds as i64 * 1000;
    now_ms() - last_seen <= timeout_ms
}

fn compute_watchdog_warning(state: &PersistedState) -> Option<String> {
    let Some(session) = state.current_session.as_ref() else {
        return None;
    };

    if !session.active {
        return None;
    }

    if !extension_online(state) {
        return Some(
            "Extension heartbeat missing. Re-open Chrome with Focus Guardian enabled.".to_string(),
        );
    }

    if matches!(state.extension_status.session_active, Some(false)) {
        return Some("Extension reports inactive session while desktop session is active.".to_string());
    }

    None
}

#[tauri::command]
fn dashboard_state(state: State<'_, SharedState>) -> DashboardResponse {
    let mut guard = state.inner.lock().expect("State lock poisoned");
    expire_session_if_needed(&mut guard);

    let response = DashboardResponse {
        session: guard.current_session.clone(),
        history: guard.history.clone(),
        violations: guard.violations.clone(),
        extension_online: extension_online(&guard),
        extension_last_seen: guard.extension_status.last_seen,
        watchdog_warning: compute_watchdog_warning(&guard),
        config: DashboardConfigSummary {
            admin_pin_configured: !guard.config.admin_pin_hash.is_empty(),
            heartbeat_timeout_seconds: guard.config.heartbeat_timeout_seconds,
            auto_restore: guard.config.auto_restore,
        },
    };

    drop(guard);
    persist_state(&state);

    response
}

#[tauri::command]
fn start_focus_session(
    request: StartSessionRequest,
    state: State<'_, SharedState>,
) -> CommandResult<FocusSession> {
    let mut guard = state.inner.lock().expect("State lock poisoned");
    expire_session_if_needed(&mut guard);

    if matches!(guard.current_session.as_ref(), Some(session) if session.active) {
        return CommandResult::err("A focus session is already active.");
    }

    let duration = request.duration_minutes.clamp(1, 1440);
    let pin = request.pin.trim();

    if pin.len() < 4 {
        return CommandResult::err("Admin PIN must be at least 4 digits.");
    }

    if guard.config.admin_pin_hash.is_empty() {
        guard.config.admin_pin_hash = hash_pin(pin);
    } else if !is_pin_valid(&guard.config, pin) {
        push_violation(
            &mut guard,
            "invalid_pin_start_attempt",
            "critical",
            json!({ "goal": request.goal }),
        );
        return CommandResult::err("Invalid admin PIN.");
    }

    let start_ts = now_ms();
    let end_ts = start_ts + i64::from(duration) * 60 * 1000;

    let session = FocusSession {
        id: Uuid::new_v4().to_string(),
        goal: if request.goal.trim().is_empty() {
            "Focused study session".to_string()
        } else {
            request.goal.trim().to_string()
        },
        source: "desktop".to_string(),
        start_ts,
        end_ts,
        duration_minutes: duration,
        active: true,
        ended_at: None,
        completed: None,
    };

    guard.current_session = Some(session.clone());

    let pin_hash = guard.config.admin_pin_hash.clone();
    push_directive(
        &mut guard,
        "start_session",
        json!({
            "durationMinutes": duration,
            "goal": session.goal,
            "pinHash": pin_hash
        }),
    );

    drop(guard);
    persist_state(&state);

    CommandResult::ok(session)
}

#[tauri::command]
fn end_focus_session(
    request: EndSessionRequest,
    state: State<'_, SharedState>,
) -> CommandResult<FocusSession> {
    let mut guard = state.inner.lock().expect("State lock poisoned");
    expire_session_if_needed(&mut guard);

    let Some(active) = guard.current_session.clone() else {
        return CommandResult::err("No active session.");
    };

    if !is_pin_valid(&guard.config, request.pin.trim()) {
        push_violation(
            &mut guard,
            "invalid_pin_end_attempt",
            "critical",
            json!({ "reason": request.reason }),
        );
        return CommandResult::err("Invalid admin PIN.");
    }

    let mut ended = active;
    ended.active = false;
    ended.ended_at = Some(now_ms());
    ended.completed = Some(ended.ended_at.unwrap_or(0) >= ended.end_ts);

    guard.history.insert(0, ended.clone());
    guard.history.truncate(1000);
    guard.current_session = None;

    push_directive(
        &mut guard,
        "end_session",
        json!({
            "force": true,
            "reason": request.reason.unwrap_or_else(|| "manual".to_string())
        }),
    );

    drop(guard);
    persist_state(&state);

    CommandResult::ok(ended)
}

#[tauri::command]
fn verify_admin_pin(request: PinRequest, state: State<'_, SharedState>) -> CommandResult<bool> {
    let guard = state.inner.lock().expect("State lock poisoned");
    CommandResult::ok(is_pin_valid(&guard.config, request.pin.trim()))
}

#[tauri::command]
fn can_close_app(request: PinRequest, state: State<'_, SharedState>) -> CommandResult<bool> {
    let mut guard = state.inner.lock().expect("State lock poisoned");
    expire_session_if_needed(&mut guard);

    let Some(active) = guard.current_session.clone() else {
        return CommandResult::ok(true);
    };

    if !active.active {
        guard.current_session = None;
        drop(guard);
        persist_state(&state);
        return CommandResult::ok(true);
    }

    if !is_pin_valid(&guard.config, request.pin.trim()) {
        push_violation(
            &mut guard,
            "invalid_pin_close_attempt",
            "critical",
            json!({}),
        );
        return CommandResult::err("Invalid admin PIN.");
    }

    let mut ended = active;
    ended.active = false;
    ended.ended_at = Some(now_ms());
    ended.completed = Some(ended.ended_at.unwrap_or(0) >= ended.end_ts);

    guard.history.insert(0, ended);
    guard.history.truncate(1000);
    guard.current_session = None;

    push_directive(
        &mut guard,
        "end_session",
        json!({
            "force": true,
            "reason": "authorized_app_close"
        }),
    );

    drop(guard);
    persist_state(&state);

    CommandResult::ok(true)
}

fn send_json_response(request: tiny_http::Request, status: u16, payload: Value) {
    let response = Response::from_string(payload.to_string())
        .with_status_code(StatusCode(status))
        .with_header(
            Header::from_bytes(b"Content-Type", b"application/json").unwrap(),
        )
        .with_header(
            Header::from_bytes(b"Access-Control-Allow-Origin", b"*").unwrap(),
        )
        .with_header(
            Header::from_bytes(b"Access-Control-Allow-Headers", b"content-type").unwrap(),
        )
        .with_header(
            Header::from_bytes(b"Access-Control-Allow-Methods", b"GET, POST, OPTIONS").unwrap(),
        );

    let _ = request.respond(response);
}

fn spawn_extension_bridge(shared: SharedState) {
    thread::spawn(move || {
        let server = match Server::http("127.0.0.1:43123") {
            Ok(server) => server,
            Err(error) => {
                eprintln!("Failed to start extension bridge: {error}");
                return;
            }
        };

        for mut request in server.incoming_requests() {
            let method = request.method().clone();
            let path = request.url().split('?').next().unwrap_or("/").to_string();

            if method == Method::Options {
                send_json_response(request, 200, json!({ "ok": true }));
                continue;
            }

            if method == Method::Post && path == "/extension/heartbeat" {
                let mut body = String::new();
                let _ = request.as_reader().read_to_string(&mut body);
                let payload = serde_json::from_str::<Value>(&body).unwrap_or_else(|_| json!({}));

                if let Ok(mut guard) = shared.inner.lock() {
                    guard.extension_status.last_seen = Some(now_ms());
                    guard.extension_status.last_event_type = payload
                        .get("eventType")
                        .and_then(Value::as_str)
                        .map(ToString::to_string);
                    guard.extension_status.extension_version = payload
                        .get("extensionVersion")
                        .and_then(Value::as_str)
                        .map(ToString::to_string);
                    guard.extension_status.session_active = payload
                        .get("session")
                        .and_then(|session| session.get("active"))
                        .and_then(Value::as_bool);
                }

                persist_state(&shared);
                send_json_response(request, 200, json!({ "ok": true }));
                continue;
            }

            if method == Method::Get && path == "/extension/directive" {
                let directive = if let Ok(mut guard) = shared.inner.lock() {
                    if guard.directives.is_empty() {
                        None
                    } else {
                        Some(guard.directives.remove(0))
                    }
                } else {
                    None
                };

                if directive.is_some() {
                    persist_state(&shared);
                }

                let payload = directive.map_or_else(
                    || json!({ "action": "none" }),
                    |entry| {
                        json!({
                            "id": entry.id,
                            "timestamp": entry.timestamp,
                            "action": entry.action,
                            "payload": entry.payload
                        })
                    },
                );

                send_json_response(request, 200, payload);
                continue;
            }

            if method == Method::Post && path == "/extension/violation" {
                let mut body = String::new();
                let _ = request.as_reader().read_to_string(&mut body);
                let payload = serde_json::from_str::<Value>(&body).unwrap_or_else(|_| json!({}));

                if let Ok(mut guard) = shared.inner.lock() {
                    push_violation(
                        &mut guard,
                        "extension_reported_violation",
                        "warning",
                        payload,
                    );
                }

                persist_state(&shared);
                send_json_response(request, 200, json!({ "ok": true }));
                continue;
            }

            send_json_response(request, 404, json!({ "ok": false, "error": "Not found" }));
        }
    });
}

fn spawn_watchdog(shared: SharedState, app: AppHandle) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(10));

        let warning = if let Ok(mut guard) = shared.inner.lock() {
            expire_session_if_needed(&mut guard);

            let warning = compute_watchdog_warning(&guard);

            let mut did_mutate = false;

            if warning.is_some() {
                if !extension_online(&guard)
                    && !has_recent_violation(&guard, "extension_heartbeat_missing", 120_000)
                {
                    push_violation(
                        &mut guard,
                        "extension_heartbeat_missing",
                        "critical",
                        json!({}),
                    );
                    did_mutate = true;
                }

                if matches!(guard.extension_status.session_active, Some(false))
                    && !has_recent_violation(&guard, "extension_session_not_active", 120_000)
                {
                    push_violation(
                        &mut guard,
                        "extension_session_not_active",
                        "critical",
                        json!({}),
                    );
                    did_mutate = true;
                }
            }

            if did_mutate {
                drop(guard);
                persist_state(&shared);
                if let Ok(guard_again) = shared.inner.lock() {
                    compute_watchdog_warning(&guard_again)
                } else {
                    warning
                }
            } else {
                warning
            }
        } else {
            None
        };

        if let Some(message) = warning {
            let _ = app.emit("focus://watchdog-warning", json!({ "message": message }));
        } else {
            let _ = app.emit("focus://watchdog-clear", json!({ "ok": true }));
        }
    });
}

#[cfg(target_os = "windows")]
fn ensure_windows_startup() {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let Ok(exe_path) = std::env::current_exe() else {
        return;
    };

    if let Ok((run_key, _)) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run")
    {
        let _ = run_key.set_value("FocusGuardian", &format!("\"{}\"", exe_path.display()));
    }
}

#[cfg(not(target_os = "windows"))]
fn ensure_windows_startup() {}

fn main() {
    let storage_path = storage_file_path();
    let loaded = load_persisted(&storage_path);

    let shared = SharedState {
        inner: Arc::new(Mutex::new(loaded)),
        storage_path,
    };

    let bridge_state = shared.clone();
    let watchdog_state = shared.clone();

    tauri::Builder::default()
        .manage(shared)
        .invoke_handler(tauri::generate_handler![
            dashboard_state,
            start_focus_session,
            end_focus_session,
            verify_admin_pin,
            can_close_app
        ])
        .setup(move |app| {
            ensure_windows_startup();
            spawn_extension_bridge(bridge_state.clone());
            spawn_watchdog(watchdog_state.clone(), app.handle().clone());

            let app_handle = app.handle().clone();
            let shared_state = app_handle.state::<SharedState>();
            persist_state(&shared_state);

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Focus Guardian");
}