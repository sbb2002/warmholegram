#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod tg;

use bytes::Bytes;
use std::{path::PathBuf, sync::Mutex, time::Instant};
use tauri::{
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
    ipc::{InvokeBody, Request},
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tg::Config;

const WIDGET: f64 = 220.0;

struct AppState {
    started: Instant,
    client: reqwest::Client,
    path: PathBuf,
    config: Mutex<Config>,
    username: Mutex<Option<String>>,
}

impl AppState {
    fn config(&self) -> Config {
        self.config.lock().unwrap().clone()
    }
    fn configured(&self) -> Result<Config, String> {
        let c = self.config();
        if c.is_configured() { Ok(c) } else { Err("먼저 설정에서 봇 토큰과 Chat ID를 입력하세요.".into()) }
    }
}

#[tauri::command]
fn app_ready(state: State<AppState>) {
    eprintln!("[wormhole] first frame: {} ms after launch", state.started.elapsed().as_millis());
}

#[tauri::command]
fn get_config(state: State<AppState>) -> Config {
    state.config()
}

#[tauri::command]
fn save_config(app: AppHandle, state: State<AppState>, mut config: Config) -> Result<(), String> {
    config.validate()?;
    let json = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    if let Some(dir) = state.path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("설정 폴더 생성 실패: {e}"))?;
    }
    std::fs::write(&state.path, json).map_err(|e| format!("설정 저장 실패: {e}"))?;
    let token_changed = state.config().bot_token != config.bot_token;
    let settings = config.settings.clone();
    *state.config.lock().unwrap() = config;
    if token_changed {
        *state.username.lock().unwrap() = None;
        refresh_username(&app);
    }
    app.emit("settings-changed", settings).map_err(|e| e.to_string())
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
async fn open_chat(state: State<'_, AppState>) -> Result<(), String> {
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
    open_url(&format!("https://web.telegram.org/k/#@{name}"))
}

// 창 생성은 Windows에서 동기 command로 하면 교착되므로 async.
#[tauri::command]
async fn open_settings(app: AppHandle) -> Result<(), String> {
    open_settings_window(&app).map_err(|e| e.to_string())
}

fn open_url(url: &str) -> Result<(), String> {
    std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", url])
        .spawn()
        .map(drop)
        .map_err(|e| format!("브라우저 열기 실패: {e}"))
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
            Err(e) => eprintln!("[wormhole] getMe 실패: {e}"),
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

fn toggle_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = if w.is_visible().unwrap_or(false) { w.hide() } else { w.show() };
    }
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // 메인 위젯: 주 모니터 작업 영역의 우측 하단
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
    if let Some(m) = app.primary_monitor()? {
        let area = m.work_area();
        let scale = m.scale_factor();
        let pos = area.position.to_logical::<f64>(scale);
        let size = area.size.to_logical::<f64>(scale);
        main = main.position(pos.x + size.width - WIDGET - 30.0, pos.y + size.height - WIDGET - 30.0);
    }
    main.build()?;
    eprintln!("[wormhole] main window built: {} ms", app.state::<AppState>().started.elapsed().as_millis());

    // 트레이
    let h = app.handle();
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
        .on_menu_event(|app, e| {
            let main = app.get_webview_window("main");
            match e.id.as_ref() {
                "show" => { main.map(|w| w.show()); }
                "hide" => { main.map(|w| w.hide()); }
                "settings" => { let _ = open_settings_window(app); }
                "quit" => app.exit(0),
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                toggle_main(tray.app_handle());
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
        .setup(move |app| {
            eprintln!("[wormhole] setup: {} ms", started.elapsed().as_millis());
            let path = app.path().app_config_dir()?.join("config.json");
            let config = std::fs::read_to_string(&path)
                .ok()
                .and_then(|s| serde_json::from_str(&s).map_err(|e| eprintln!("[wormhole] config 파싱 실패: {e}")).ok())
                .unwrap_or_default();
            let client = reqwest::Client::builder()
                .connect_timeout(std::time::Duration::from_secs(10))
                .timeout(std::time::Duration::from_secs(300))
                .build()?;
            app.manage(AppState { started, client, path, config: Mutex::new(config), username: Mutex::new(None) });
            setup(app)
        })
        .on_window_event(|w, e| {
            // 메인 위젯은 Alt+F4로 닫혀도 숨기기만 한다 (종료는 트레이에서)
            if let (WindowEvent::CloseRequested { api, .. }, "main") = (e, w.label()) {
                api.prevent_close();
                let _ = w.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            app_ready, get_config, save_config, send_text, send_file, open_chat, open_settings
        ])
        .run(tauri::generate_context!())
        .expect("wormhole 실행 실패");
}

#[cfg(test)]
mod tests {
    #[test]
    fn decodes_names() {
        assert_eq!(super::percent_decode("%ED%95%9C%EA%B8%80%20a.txt"), "한글 a.txt");
        assert_eq!(super::percent_decode("100%.txt"), "100%.txt");
    }
}
