#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod tg;

use bytes::Bytes;
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{Mutex, atomic::{AtomicU64, Ordering}},
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
    ipc::{InvokeBody, Request},
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tg::{Config, TgError};
use winreg::{RegKey, enums::{HKEY_CLASSES_ROOT, HKEY_CURRENT_USER}};

const WIDGET: f64 = 220.0;
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_VALUE: &str = "Wormhole";

struct AppState {
    started: Instant,
    client: reqwest::Client,
    path: PathBuf,
    config: Mutex<Config>,
    username: Mutex<Option<String>>,
    move_gen: AtomicU64,
}

impl AppState {
    fn config(&self) -> Config {
        self.config.lock().unwrap().clone()
    }
    fn configured(&self) -> Result<Config, String> {
        let c = self.config();
        if c.is_configured() { Ok(c) } else { Err("먼저 설정에서 봇 토큰과 Chat ID를 입력하세요.".into()) }
    }
    fn persist(&self) -> Result<(), String> {
        let json = serde_json::to_string_pretty(&self.config()).map_err(|e| e.to_string())?;
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("설정 폴더 생성 실패: {e}"))?;
        }
        // 임시 파일에 쓴 뒤 교체: 저장 도중 꺼져도 기존 설정이 깨지지 않는다
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, json)
            .and_then(|_| std::fs::rename(&tmp, &self.path))
            .map_err(|e| format!("설정 저장 실패: {e}"))
    }
    /// 봇 username과 대화방 이름을 동시에 조회한다.
    async fn connection(&self, cfg: &Config) -> Result<Connection, TgError> {
        let (bot, chat) = futures_util::join!(
            tg::get_username(&self.client, &cfg.bot_token),
            tg::get_chat_title(&self.client, &cfg.bot_token, &cfg.chat_id)
        );
        let (bot_username, chat_title) = (bot?, chat?);
        *self.username.lock().unwrap() = Some(bot_username.clone());
        Ok(Connection { bot_username, chat_title })
    }
}

#[derive(Serialize)]
struct Connection {
    bot_username: String,
    chat_title: String,
}

#[derive(Serialize)]
struct SaveResult {
    connection: Option<Connection>,
    warning: Option<String>,
}

#[tauri::command]
fn app_ready(state: State<AppState>) {
    eprintln!("[wormhole] first frame: {} ms after launch", state.started.elapsed().as_millis());
}

#[tauri::command]
fn get_config(state: State<AppState>) -> Config {
    Config { autostart: autostart_enabled(), ..state.config() }
}

#[tauri::command]
fn is_configured(state: State<AppState>) -> bool {
    state.config().is_configured()
}

/// 형식 검사 → 텔레그램 연결 확인 → 저장.
/// 텔레그램이 거절하면 저장하지 않고, 네트워크 문제면 저장하고 경고한다.
#[tauri::command]
async fn save_config(app: AppHandle, state: State<'_, AppState>, mut config: Config) -> Result<SaveResult, String> {
    config.validate()?;
    let mut warnings = Vec::new();
    let connection = match state.connection(&config).await {
        Ok(c) => Some(c),
        Err(TgError::Api(m)) => return Err(m),
        Err(TgError::Net(m)) => {
            warnings.push(format!("연결은 확인하지 못했지만 저장했습니다. {m}"));
            None
        }
    };
    if let Err(e) = set_autostart(config.autostart) {
        warnings.push(e);
    }
    config.position = state.config().position; // 위치는 Rust만 관리
    let settings = config.settings.clone();
    *state.config.lock().unwrap() = config;
    if connection.is_none() {
        *state.username.lock().unwrap() = None;
    }
    state.persist()?;
    let _ = app.emit("settings-changed", settings);
    Ok(SaveResult { connection, warning: (!warnings.is_empty()).then(|| warnings.join(" ")) })
}

#[tauri::command]
async fn get_connection(state: State<'_, AppState>) -> Result<Connection, String> {
    let cfg = state.configured()?;
    Ok(state.connection(&cfg).await?)
}

#[tauri::command]
async fn send_text(state: State<'_, AppState>, text: String) -> Result<(), String> {
    let cfg = state.configured()?;
    tg::send_text(&state.client, &cfg, text).await
}

/// raw body = 파일 바이트, 헤더 x-name(URI 인코딩된 파일 이름), x-id(진행률 매칭용).
#[tauri::command]
async fn send_file(app: AppHandle, state: State<'_, AppState>, request: Request<'_>) -> Result<(), String> {
    let cfg = state.configured()?;
    let InvokeBody::Raw(data) = request.body() else {
        return Err("파일 데이터가 없습니다.".into());
    };
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let name = percent_decode(&header("x-name"));
    let name = if name.is_empty() { "file".to_string() } else { name };
    let id = header("x-id");
    let progress = move |sent: usize, total: usize| {
        let _ = app.emit_to("main", "send-progress", serde_json::json!({ "id": id, "sent": sent, "total": total }));
    };
    tg::send_file(&state.client, &cfg, &name, Bytes::copy_from_slice(data), progress).await
}

#[tauri::command]
async fn open_chat(app: AppHandle) -> Result<(), String> {
    open_chat_impl(&app).await
}

// 창 생성은 Windows에서 동기 command로 하면 교착되므로 async.
#[tauri::command]
async fn open_settings(app: AppHandle) -> Result<(), String> {
    open_settings_window(&app).map_err(|e| e.to_string())
}

/// 우클릭 메뉴. 메뉴 이벤트는 트레이와 같은 전역 핸들러(handle_menu)가 처리한다.
#[tauri::command]
fn show_menu(window: WebviewWindow) -> Result<(), String> {
    let h = window.app_handle();
    let menu = (|| {
        Menu::with_items(h, &[
            &MenuItem::with_id(h, "chat", "대화방 열기", true, None::<&str>)?,
            &MenuItem::with_id(h, "settings", "설정", true, None::<&str>)?,
            &PredefinedMenuItem::separator(h)?,
            &MenuItem::with_id(h, "hide", "숨기기", true, None::<&str>)?,
            &MenuItem::with_id(h, "quit", "종료", true, None::<&str>)?,
        ])
    })()
    .map_err(|e| e.to_string())?;
    window.popup_menu(&menu).map_err(|e| e.to_string())
}

async fn open_chat_impl(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let cached = state.username.lock().unwrap().clone();
    let name = match cached {
        Some(n) => n,
        None => {
            let cfg = state.configured()?;
            let n = tg::get_username(&state.client, &cfg.bot_token).await?;
            *state.username.lock().unwrap() = Some(n.clone());
            n
        }
    };
    // Telegram Desktop이 설치되어 있으면 앱에서, 없으면 웹에서 연다.
    let url = if RegKey::predef(HKEY_CLASSES_ROOT).open_subkey(r"tg\shell\open\command").is_ok() {
        format!("tg://resolve?domain={name}")
    } else {
        format!("https://web.telegram.org/k/#@{name}")
    };
    std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", &url])
        .spawn()
        .map(drop)
        .map_err(|e| format!("대화방 열기 실패: {e}"))
}

fn autostart_enabled() -> bool {
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(RUN_KEY)
        .and_then(|k| k.get_value::<String, _>(RUN_VALUE))
        .is_ok()
}

fn set_autostart(on: bool) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("자동 실행 설정 실패: {e}");
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(RUN_KEY).map_err(fail)?;
    if on {
        let exe = std::env::current_exe().map_err(fail)?;
        key.set_value(RUN_VALUE, &format!("\"{}\"", exe.display())).map_err(fail)
    } else {
        match key.delete_value(RUN_VALUE) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(fail(e)),
            _ => Ok(()),
        }
    }
}

/// 설정 읽기. BOM은 무시한다. 읽을 수 없는 파일은 config.broken.json으로 보존해서
/// 이후 저장(위치 기억 등)이 사용자의 토큰을 기본값으로 덮어쓰지 않게 한다.
fn load_config(path: &std::path::Path) -> Config {
    let Ok(text) = std::fs::read_to_string(path) else { return Config::default() };
    match serde_json::from_str(text.trim_start_matches('\u{feff}')) {
        Ok(c) => c,
        Err(e) => {
            let backup = path.with_extension("broken.json");
            eprintln!("[wormhole] config 파싱 실패({e}), {} 로 보존", backup.display());
            let _ = std::fs::rename(path, backup);
            Config::default()
        }
    }
}

/// `%XX` 디코딩 (encodeURIComponent의 역). 잘못된 시퀀스는 그대로 둔다.
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = b.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        match (b[i], hex) {
            (b'%', Some(v)) => { out.push(v); i += 3; }
            (c, _) => { out.push(c); i += 1; }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 봇 username을 백그라운드에서 조회해 캐시한다 (더블클릭 시 즉시 열리도록).
fn refresh_username(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let cfg = state.config();
        if !cfg.is_configured() {
            return;
        }
        match tg::get_username(&state.client, &cfg.bot_token).await {
            Ok(n) => *state.username.lock().unwrap() = Some(n),
            Err(e) => eprintln!("[wormhole] getMe 실패: {}", String::from(e)),
        }
    });
}

fn open_settings_window(app: &AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("settings") {
        w.unminimize()?;
        w.show()?;
        return w.set_focus();
    }
    WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
        .title("웜홀 설정")
        .inner_size(420.0, 560.0)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .center()
        .build()
        .map(drop)
}

/// 위젯을 보이게 하고 summon 연출을 요청한다 (재실행·트레이 보이기).
fn summon(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.emit("summon", ());
    }
}

fn handle_menu(app: &AppHandle, id: &str) {
    match id {
        "show" => summon(app),
        "hide" => { app.get_webview_window("main").map(|w| w.hide()); }
        "settings" => { let _ = open_settings_window(app); }
        "chat" => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = open_chat_impl(&app).await {
                    eprintln!("[wormhole] {e}");
                }
            });
        }
        "quit" => app.exit(0),
        _ => {}
    }
}

/// 저장된 위치가 어느 모니터의 작업 영역 안에 있으면 그대로, 아니면 주 모니터 우측 하단.
fn initial_position(app: &tauri::App, saved: Option<[f64; 2]>) -> tauri::Result<Option<(f64, f64)>> {
    let logical = |m: &tauri::Monitor| {
        let a = m.work_area();
        (a.position.to_logical::<f64>(m.scale_factor()), a.size.to_logical::<f64>(m.scale_factor()))
    };
    if let Some([x, y]) = saved {
        let (cx, cy) = (x + WIDGET / 2.0, y + WIDGET / 2.0);
        let visible = app.available_monitors()?.iter().map(logical).any(|(p, s)| {
            cx >= p.x && cx <= p.x + s.width && cy >= p.y && cy <= p.y + s.height
        });
        if visible {
            return Ok(Some((x, y)));
        }
    }
    Ok(app.primary_monitor()?.map(|m| {
        let (p, s) = logical(&m);
        (p.x + s.width - WIDGET - 30.0, p.y + s.height - WIDGET - 30.0)
    }))
}

/// 위젯 이동이 600ms 멈추면 위치를 저장한다.
fn remember_position(w: &tauri::Window, pos: tauri::PhysicalPosition<i32>) {
    let app = w.app_handle().clone();
    let p = pos.to_logical::<f64>(w.scale_factor().unwrap_or(1.0));
    let state = app.state::<AppState>();
    state.config.lock().unwrap().position = Some([p.x, p.y]);
    let generation = state.move_gen.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(600));
        let state = app.state::<AppState>();
        if state.move_gen.load(Ordering::SeqCst) == generation {
            if let Err(e) = state.persist() {
                eprintln!("[wormhole] {e}");
            }
        }
    });
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let saved = app.state::<AppState>().config().position;
    let mut main = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Wormhole")
        .inner_size(WIDGET, WIDGET)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .disable_drag_drop_handler(); // HTML5 DnD로 파일·텍스트를 모두 받는다
    if let Some((x, y)) = initial_position(app, saved)? {
        main = main.position(x, y);
    }
    main.build()?;
    eprintln!("[wormhole] main window built: {} ms", app.state::<AppState>().started.elapsed().as_millis());

    let h = app.handle();
    let menu = Menu::with_items(h, &[
        &MenuItem::with_id(h, "show", "웜홀 보이기", true, None::<&str>)?,
        &MenuItem::with_id(h, "hide", "웜홀 숨기기", true, None::<&str>)?,
        &PredefinedMenuItem::separator(h)?,
        &MenuItem::with_id(h, "chat", "대화방 열기", true, None::<&str>)?,
        &MenuItem::with_id(h, "settings", "설정", true, None::<&str>)?,
        &PredefinedMenuItem::separator(h)?,
        &MenuItem::with_id(h, "quit", "종료", true, None::<&str>)?,
    ])?;
    TrayIconBuilder::new()
        .icon(app.default_window_icon().cloned().ok_or("아이콘 없음")?)
        .tooltip("Wormhole")
        .menu(&menu)
        .show_menu_on_left_click(false)
        // 트레이 메뉴와 우클릭 메뉴(show_menu)의 이벤트를 모두 받는다
        .on_menu_event(|app, e| handle_menu(app, e.id.as_ref()))
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                let app = tray.app_handle();
                match app.get_webview_window("main") {
                    Some(w) if w.is_visible().unwrap_or(false) => { let _ = w.hide(); }
                    _ => summon(app),
                }
            }
        })
        .build(app)?;

    if app.state::<AppState>().config().is_configured() {
        refresh_username(h);
    } else {
        open_settings_window(h)?;
    }
    Ok(())
}

fn main() {
    let started = Instant::now();
    tauri::Builder::default()
        // 두 번째 실행은 새 창 대신 기존 위젯을 불러낸다 (반드시 첫 플러그인)
        .plugin(tauri_plugin_single_instance::init(|app, _, _| summon(app)))
        .setup(move |app| {
            eprintln!("[wormhole] setup: {} ms", started.elapsed().as_millis());
            let path = app.path().app_config_dir()?.join("config.json");
            let config = load_config(&path);
            let client = reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(300))
                .build()?;
            app.manage(AppState {
                started,
                client,
                path,
                config: Mutex::new(config),
                username: Mutex::new(None),
                move_gen: AtomicU64::new(0),
            });
            setup(app)
        })
        .on_window_event(|w, e| match (e, w.label()) {
            // 메인 위젯은 Alt+F4로 닫혀도 숨기기만 한다 (종료는 메뉴에서)
            (WindowEvent::CloseRequested { api, .. }, "main") => {
                api.prevent_close();
                let _ = w.hide();
            }
            (WindowEvent::Moved(pos), "main") => remember_position(w, *pos),
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            app_ready, get_config, is_configured, save_config, get_connection, send_text, send_file,
            open_chat, open_settings, show_menu
        ])
        .run(tauri::generate_context!())
        .expect("wormhole 실행 실패");
}

#[cfg(test)]
mod tests {
    #[test]
    fn loads_config_safely() {
        let dir = std::env::temp_dir().join(format!("wormhole-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("config.json");
        std::fs::write(&p, "\u{feff}{\"bot_token\":\"1:a\",\"chat_id\":\"2\"}").unwrap();
        assert!(super::load_config(&p).is_configured(), "BOM이 있어도 읽혀야 한다");
        std::fs::write(&p, "{broken").unwrap();
        assert!(!super::load_config(&p).is_configured());
        assert!(!p.exists() && dir.join("config.broken.json").exists(), "깨진 파일은 보존해야 한다");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn decodes_names() {
        assert_eq!(super::percent_decode("%ED%95%9C%EA%B8%80%20a.txt"), "한글 a.txt");
        assert_eq!(super::percent_decode("100%.txt"), "100%.txt");
    }
}
