#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod tg;

use bytes::Bytes;
use serde::Serialize;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Mutex, atomic::{AtomicU64, Ordering}},
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
    ipc::{InvokeBody, Request},
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tg::{ChatInfo, Config, SaveError, Side, TgError};
use winreg::{RegKey, enums::{HKEY_CLASSES_ROOT, HKEY_CURRENT_USER}};

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_VALUE: &str = "Wormhole";
/// 프론트엔드가 layout을 부르기 전의 첫 크기 (접힌 캐비넷)
const FIRST_SIZE: (f64, f64) = (34.0, 480.0);
/// 캐비넷 창의 실제 폭. 폭을 바꾸면 WebView2가 한 박자 늦게 따라와 깜빡이므로 고정하고,
/// layout이 요청한 폭만큼만 마우스를 받는다 (나머지는 클릭이 뒤 창으로 통과).
const WINDOW_W: f64 = 340.0;

struct AppState {
    started: Instant,
    client: reqwest::Client,
    path: PathBuf,
    config: Mutex<Config>,
    username: Mutex<Option<String>>,
    /// chat_id → getChat 결과 (대화방 열기용)
    chats: Mutex<HashMap<String, ChatInfo>>,
    /// 캐비넷의 (마우스를 받는 폭, 창 높이). layout이 정한다
    size: Mutex<(f64, f64)>,
    dock_gen: AtomicU64,
}

impl AppState {
    fn config(&self) -> Config {
        self.config.lock().unwrap().clone()
    }
    fn configured(&self) -> Result<Config, String> {
        let c = self.config();
        if c.is_configured() { Ok(c) } else { Err("먼저 설정에서 봇 토큰과 대화방을 입력하세요.".into()) }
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
    async fn chat(&self, token: &str, chat_id: &str) -> Result<ChatInfo, TgError> {
        let info = tg::get_chat(&self.client, token, chat_id).await?;
        self.chats.lock().unwrap().insert(chat_id.to_string(), info.clone());
        Ok(info)
    }
    /// getMe와 대화방마다 getChat을 동시에 호출한다. 토큰 오류만 Err, 대화방 오류는 결과 안에 담는다.
    async fn connection(&self, cfg: &Config) -> Result<(Connection, Vec<Result<ChatInfo, TgError>>), TgError> {
        let token = &cfg.bot_token;
        let (bot, chats) = futures_util::join!(
            tg::get_username(&self.client, token),
            futures_util::future::join_all(cfg.targets.iter().map(|t| self.chat(token, &t.chat_id)))
        );
        let bot_username = bot?;
        *self.username.lock().unwrap() = Some(bot_username.clone());
        let statuses = cfg
            .targets
            .iter()
            .zip(&chats)
            .map(|(t, r)| match r {
                Ok(c) => ChatStatus { id: t.id.clone(), title: c.title.clone(), kind: c.kind.clone(), error: None },
                Err(TgError::Net(m) | TgError::Api(m)) => {
                    ChatStatus { id: t.id.clone(), title: t.name.clone(), kind: String::new(), error: Some(m.clone()) }
                }
            })
            .collect();
        Ok((Connection { bot_username, chats: statuses }, chats))
    }
}

#[derive(Serialize)]
struct ChatStatus {
    id: String,
    title: String,
    kind: String,
    error: Option<String>,
}

#[derive(Serialize)]
struct Connection {
    bot_username: String,
    chats: Vec<ChatStatus>,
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
/// 텔레그램이 거절하면 저장하지 않고(문제 대화방을 target으로), 네트워크 문제면 저장하고 경고한다.
#[tauri::command]
async fn save_config(app: AppHandle, state: State<'_, AppState>, mut config: Config) -> Result<SaveResult, SaveError> {
    config.validate()?;
    let mut warnings = Vec::new();
    let connection = match state.connection(&config).await {
        Ok((conn, chats)) => {
            for ((t, r), n) in config.targets.iter_mut().zip(chats).zip(1..) {
                match r {
                    Err(TgError::Api(m)) => return Err(SaveError { message: m, target: Some(t.id.clone()) }),
                    Err(TgError::Net(m)) => warnings.push(m),
                    Ok(c) if t.name.is_empty() => t.name = c.title,
                    Ok(_) => {}
                }
                if t.name.is_empty() {
                    t.name = format!("대화방 {n}");
                }
            }
            Some(conn)
        }
        Err(TgError::Api(m)) => return Err(m.into()),
        Err(TgError::Net(m)) => {
            warnings.push(m);
            for (t, n) in config.targets.iter_mut().zip(1..) {
                if t.name.is_empty() {
                    t.name = format!("대화방 {n}");
                }
            }
            None
        }
    };
    if connection.is_none() || !warnings.is_empty() {
        warnings.insert(0, "연결은 확인하지 못했지만 저장했습니다.".into());
        warnings.truncate(2);
    }
    if let Err(e) = set_autostart(config.autostart) {
        warnings.push(e);
    }
    if connection.is_none() {
        *state.username.lock().unwrap() = None;
    }
    *state.config.lock().unwrap() = config.clone();
    state.persist()?;
    redock(&app);
    let _ = app.emit("settings-changed", config);
    Ok(SaveResult { connection, warning: (!warnings.is_empty()).then(|| warnings.join(" ")) })
}

#[tauri::command]
async fn get_connection(state: State<'_, AppState>) -> Result<Connection, String> {
    let cfg = state.configured()?;
    Ok(state.connection(&cfg).await?.0)
}

#[tauri::command]
async fn send_text(state: State<'_, AppState>, target: String, text: String) -> Result<(), String> {
    let cfg = state.configured()?;
    let chat = cfg.target(&target)?.chat_id.clone();
    tg::send_text(&state.client, &cfg.bot_token, &chat, text).await
}

/// raw body = 파일 바이트, 헤더 x-name(URI 인코딩된 파일 이름), x-id(진행률 매칭용), x-target(Target.id).
#[tauri::command]
async fn send_file(app: AppHandle, state: State<'_, AppState>, request: Request<'_>) -> Result<(), String> {
    let cfg = state.configured()?;
    let InvokeBody::Raw(data) = request.body() else {
        return Err("파일 데이터가 없습니다.".into());
    };
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let chat = cfg.target(&header("x-target"))?.chat_id.clone();
    let name = percent_decode(&header("x-name"));
    let name = if name.is_empty() { "file".to_string() } else { name };
    let id = header("x-id");
    let progress = move |sent: usize, total: usize| {
        let _ = app.emit_to("main", "send-progress", serde_json::json!({ "id": id, "sent": sent, "total": total }));
    };
    tg::send_file(&state.client, &cfg.bot_token, &chat, &name, Bytes::copy_from_slice(data), progress).await
}

#[tauri::command]
async fn open_chat(app: AppHandle, target: String) -> Result<(), String> {
    open_chat_impl(&app, &target).await
}

// 창 생성은 Windows에서 동기 command로 하면 교착되므로 async.
#[tauri::command]
async fn open_settings(app: AppHandle) -> Result<(), String> {
    open_settings_window(&app).map_err(|e| e.to_string())
}

/// 우클릭 메뉴. 메뉴 이벤트는 트레이와 같은 전역 핸들러(handle_menu)가 처리한다.
#[tauri::command]
fn show_menu(window: WebviewWindow, state: State<AppState>, target: Option<String>) -> Result<(), String> {
    let h = window.app_handle();
    let chat = target.and_then(|id| state.config().target(&id).ok().map(|t| (format!("chat:{id}"), format!("{} 열기", t.name))));
    let menu = (|| {
        let menu = Menu::with_items(h, &[
            &MenuItem::with_id(h, "settings", "설정", true, None::<&str>)?,
            &PredefinedMenuItem::separator(h)?,
            &MenuItem::with_id(h, "hide", "숨기기", true, None::<&str>)?,
            &MenuItem::with_id(h, "quit", "종료", true, None::<&str>)?,
        ])?;
        if let Some((id, label)) = &chat {
            menu.prepend(&MenuItem::with_id(h, id, label, true, None::<&str>)?)?;
        }
        Ok::<_, tauri::Error>(menu)
    })()
    .map_err(|e| e.to_string())?;
    window.popup_menu(&menu).map_err(|e| e.to_string())
}

/// 캐비넷 크기 변경. 가장자리에 붙인 채 세로 중심을 유지한다.
#[tauri::command]
fn layout(app: AppHandle, state: State<AppState>, width: f64, height: f64) {
    *state.size.lock().unwrap() = (width.clamp(20.0, 800.0), height.clamp(40.0, 2000.0));
    redock(&app);
}

/// 세로 드래그. y = 커서 screenY(논리 px). 멈추고 600ms 뒤 저장한다.
#[tauri::command]
fn move_dock(app: AppHandle, state: State<AppState>, y: f64) {
    let Some((top, height)) = work_area(&app).map(|(_, y, _, h)| (y, h)) else { return };
    state.config.lock().unwrap().dock.y = ((y - top) / height).clamp(0.0, 1.0);
    redock(&app);
    let generation = state.dock_gen.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(600));
        let state = app.state::<AppState>();
        if state.dock_gen.load(Ordering::SeqCst) == generation {
            if let Err(e) = state.persist() {
                eprintln!("[wormhole] {e}");
            }
        }
    });
}

/// 커서가 캐비넷의 마우스 영역(도킹한 가장자리에서 layout 폭만큼) 위에 있을 때만 창이 마우스를 받게 한다.
/// 드래그 중에도 커서 위치는 읽히므로, 파일을 끌고 오면 영역에 닿는 순간 드롭을 받을 수 있게 된다.
fn watch_cursor(app: AppHandle) {
    std::thread::spawn(move || {
        let mut ignoring = true;
        loop {
            std::thread::sleep(Duration::from_millis(30));
            let Some(w) = app.get_webview_window("main") else { continue };
            if !w.is_visible().unwrap_or(false) {
                continue;
            }
            let (Ok(c), Ok(p), Ok(s), Ok(scale)) = (app.cursor_position(), w.outer_position(), w.outer_size(), w.scale_factor()) else {
                continue;
            };
            let state = app.state::<AppState>();
            let hot = state.size.lock().unwrap().0 * scale;
            let (left, right) = match state.config().dock.side {
                Side::Right => (p.x as f64 + s.width as f64 - hot, p.x as f64 + s.width as f64),
                Side::Left => (p.x as f64, p.x as f64 + hot),
            };
            let inside = c.x >= left && c.x < right && c.y >= p.y as f64 && c.y < p.y as f64 + s.height as f64;
            if inside == ignoring && w.set_ignore_cursor_events(!inside).is_ok() {
                ignoring = !inside;
            }
        }
    });
}

/// 주 모니터 작업 영역 (논리 x, y, 폭, 높이).
fn work_area(app: &AppHandle) -> Option<(f64, f64, f64, f64)> {
    let m = app.primary_monitor().ok().flatten()?;
    let a = m.work_area();
    let p = a.position.to_logical::<f64>(m.scale_factor());
    let s = a.size.to_logical::<f64>(m.scale_factor());
    Some((p.x, p.y, s.width, s.height))
}

/// 캐비넷 창의 위치: side 가장자리에 붙이고, 세로 중심 = 작업 영역 × dock.y (화면 밖으로 나가지 않게).
fn dock_position(area: (f64, f64, f64, f64), dock: &tg::Dock, (w, h): (f64, f64)) -> (f64, f64) {
    let (ax, ay, aw, ah) = area;
    let x = match dock.side {
        Side::Right => ax + aw - w,
        Side::Left => ax,
    };
    let y = (ay + ah * dock.y - h / 2.0).clamp(ay, (ay + ah - h).max(ay));
    (x, y)
}

/// 현재 크기와 dock 설정으로 캐비넷을 다시 붙인다 (layout, 저장, 보이기, 모니터 변경 후).
fn redock(app: &AppHandle) {
    let (Some(w), Some(area)) = (app.get_webview_window("main"), work_area(app)) else { return };
    let state = app.state::<AppState>();
    let size = *state.size.lock().unwrap();
    let (x, y) = dock_position(area, &state.config().dock, (WINDOW_W, size.1));
    let _ = w.set_position(LogicalPosition::new(x, y));
    let _ = w.set_size(LogicalSize::new(WINDOW_W, size.1));
}

async fn open_chat_impl(app: &AppHandle, target: &str) -> Result<(), String> {
    let state = app.state::<AppState>();
    let cfg = state.configured()?;
    let chat_id = cfg.target(target)?.chat_id.clone();
    let cached = state.chats.lock().unwrap().get(&chat_id).cloned();
    let chat = match cached {
        Some(c) => c,
        None => state.chat(&cfg.bot_token, &chat_id).await?,
    };
    // 개인 대화 → 봇, 공개 그룹·채널 → 그 username, 비공개 → 웹에서 chat_id로
    let domain = match (chat.kind.as_str(), chat.username) {
        ("private", _) => {
            let cached = state.username.lock().unwrap().clone();
            Some(match cached {
                Some(n) => n,
                None => {
                    let n = tg::get_username(&state.client, &cfg.bot_token).await?;
                    *state.username.lock().unwrap() = Some(n.clone());
                    n
                }
            })
        }
        (_, u) => u,
    };
    let desktop = RegKey::predef(HKEY_CLASSES_ROOT).open_subkey(r"tg\shell\open\command").is_ok();
    let url = match domain {
        Some(d) if desktop => format!("tg://resolve?domain={d}"),
        Some(d) => format!("https://web.telegram.org/k/#@{d}"),
        None => format!("https://web.telegram.org/k/#{chat_id}"),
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

/// 설정 읽기. BOM은 무시하고 v2 형식은 옮긴다. 읽을 수 없는 파일은 config.broken.json으로 보존해서
/// 이후 저장(dock 위치 등)이 사용자의 토큰을 기본값으로 덮어쓰지 않게 한다.
/// 반환값의 bool은 v2에서 옮겨서 다시 저장해야 하는지.
fn load_config(path: &std::path::Path) -> (Config, bool) {
    let Ok(text) = std::fs::read_to_string(path) else { return Default::default() };
    match serde_json::from_str::<Config>(text.trim_start_matches('\u{feff}')) {
        Ok(mut c) => {
            let migrated = c.migrate();
            (c, migrated)
        }
        Err(e) => {
            let backup = path.with_extension("broken.json");
            eprintln!("[wormhole] config 파싱 실패({e}), {} 로 보존", backup.display());
            let _ = std::fs::rename(path, backup);
            Default::default()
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

/// 봇과 대화방 정보를 백그라운드에서 조회해 캐시한다 (더블클릭 시 즉시 열리도록).
fn warm_cache(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let cfg = state.config();
        if cfg.is_configured() {
            if let Err(e) = state.connection(&cfg).await {
                eprintln!("[wormhole] 연결 확인 실패: {}", String::from(e));
            }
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

/// 캐비넷을 보이게 하고(가장자리에 다시 붙여서) summon 연출을 요청한다 (재실행·트레이 보이기).
fn summon(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        redock(app);
        let _ = w.show();
        let _ = w.emit("summon", ());
    }
}

fn handle_menu(app: &AppHandle, id: &str) {
    match id {
        "show" => summon(app),
        "hide" => { app.get_webview_window("main").map(|w| w.hide()); }
        "settings" => { let _ = open_settings_window(app); }
        "quit" => app.exit(0),
        id => {
            if let Some(target) = id.strip_prefix("chat:") {
                let (app, target) = (app.clone(), target.to_string());
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = open_chat_impl(&app, &target).await {
                        eprintln!("[wormhole] {e}");
                    }
                });
            }
        }
    }
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let h = app.handle();
    let mut main = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Wormhole")
        .inner_size(WINDOW_W, FIRST_SIZE.1)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .disable_drag_drop_handler(); // HTML5 DnD로 파일·텍스트를 모두 받는다
    if let Some(area) = work_area(h) {
        let (x, y) = dock_position(area, &app.state::<AppState>().config().dock, (WINDOW_W, FIRST_SIZE.1));
        main = main.position(x, y);
    }
    main.build()?.set_ignore_cursor_events(true)?;
    watch_cursor(h.clone());
    eprintln!("[wormhole] main window built: {} ms", app.state::<AppState>().started.elapsed().as_millis());

    let menu = Menu::with_items(h, &[
        &MenuItem::with_id(h, "show", "웜홀 보이기", true, None::<&str>)?,
        &MenuItem::with_id(h, "hide", "웜홀 숨기기", true, None::<&str>)?,
        &PredefinedMenuItem::separator(h)?,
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
        warm_cache(h);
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
            let (config, migrated) = load_config(&path);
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
                chats: Mutex::new(HashMap::new()),
                size: Mutex::new(FIRST_SIZE),
                dock_gen: AtomicU64::new(0),
            });
            if migrated {
                if let Err(e) = app.state::<AppState>().persist() {
                    eprintln!("[wormhole] {e}");
                }
            }
            setup(app)
        })
        .on_window_event(|w, e| match (e, w.label()) {
            // 캐비넷은 Alt+F4로 닫혀도 숨기기만 한다 (종료는 메뉴에서)
            (WindowEvent::CloseRequested { api, .. }, "main") => {
                api.prevent_close();
                let _ = w.hide();
            }
            // 해상도·배율이 바뀌면 가장자리에 다시 붙인다
            (WindowEvent::ScaleFactorChanged { .. }, "main") => redock(w.app_handle()),
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            app_ready, get_config, is_configured, save_config, get_connection, send_text, send_file,
            open_chat, open_settings, show_menu, layout, move_dock
        ])
        .run(tauri::generate_context!())
        .expect("wormhole 실행 실패");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_config_safely() {
        let dir = std::env::temp_dir().join(format!("wormhole-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("config.json");
        std::fs::write(&p, "\u{feff}{\"bot_token\":\"1:a\",\"chat_id\":\"2\"}").unwrap();
        let (c, migrated) = load_config(&p);
        assert!(c.is_configured() && migrated, "BOM이 있어도 읽히고 v2는 옮겨야 한다");
        std::fs::write(&p, "{broken").unwrap();
        assert!(!load_config(&p).0.is_configured());
        assert!(!p.exists() && dir.join("config.broken.json").exists(), "깨진 파일은 보존해야 한다");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn decodes_names() {
        assert_eq!(percent_decode("%ED%95%9C%EA%B8%80%20a.txt"), "한글 a.txt");
        assert_eq!(percent_decode("100%.txt"), "100%.txt");
    }

    #[test]
    fn docks_to_edge() {
        let area = (0.0, 0.0, 1920.0, 1040.0);
        let mut dock = tg::Dock::default();
        assert_eq!(dock_position(area, &dock, (34.0, 400.0)), (1886.0, 320.0));
        dock.side = Side::Left;
        dock.y = 0.0; // 위로 넘치면 작업 영역 안으로
        assert_eq!(dock_position(area, &dock, (340.0, 400.0)), (0.0, 0.0));
        dock.y = 1.0;
        assert_eq!(dock_position(area, &dock, (34.0, 400.0)).1, 640.0);
    }
}
