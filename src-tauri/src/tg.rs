//! 설정 모델과 텔레그램 Bot API 호출.
use bytes::Bytes;
use reqwest::{Body, Client, multipart::{Form, Part}};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;

pub const MAX_UPLOAD: usize = 50 * 1024 * 1024; // Bot API 업로드 한도
pub const MAX_PHOTO: usize = 10 * 1024 * 1024; // sendPhoto 한도
const MAX_TEXT: usize = 4096; // sendMessage 한도 (문자 수)
const CHUNK: usize = 64 * 1024;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Target {
    pub id: String,
    pub name: String,
    pub chat_id: String,
    pub bot_token: String,
    pub color: String,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    #[default]
    Right,
    Left,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Dock {
    pub side: Side,
    /// 세로 중심 = 작업 영역 높이 × y (0~1)
    pub y: f64,
}

impl Default for Dock {
    fn default() -> Self {
        Self { side: Side::Right, y: 0.5 }
    }
}

pub const MAX_TARGETS: usize = 8;
pub const PALETTE: [&str; 6] = ["#8b7bff", "#5ce1ff", "#ffb25c", "#ff6ad5", "#6dff9e", "#ff7a7a"];

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub targets: Vec<Target>,
    pub dock: Dock,
    pub autostart: bool,
    /// v2·v3의 공통 토큰과 v2의 단일 대화방. 읽을 때만 쓰고 각 탭으로 옮긴다.
    #[serde(skip_serializing)]
    pub bot_token: String,
    #[serde(skip_serializing)]
    pub chat_id: String,
}

/// save_target의 거절 값. field는 문제가 있는 입력 칸.
#[derive(Debug, Serialize, PartialEq)]
pub struct FieldError {
    pub message: String,
    pub field: Option<&'static str>,
}

impl From<String> for FieldError {
    fn from(message: String) -> Self {
        Self { message, field: None }
    }
}

fn at(field: &'static str, message: impl Into<String>) -> FieldError {
    FieldError { message: message.into(), field: Some(field) }
}

impl Target {
    /// 공백 제거, 형식 검사. 색이 이상하면 팔레트 색으로.
    pub fn validate(&mut self, index: usize) -> Result<(), FieldError> {
        self.bot_token = self.bot_token.trim().to_string();
        self.chat_id = self.chat_id.trim().to_string();
        self.name = self.name.trim().chars().take(32).collect();
        if self.id.trim().is_empty() {
            return Err("탭 id가 없습니다.".to_string().into());
        }
        let token_ok = self.bot_token.split_once(':').is_some_and(|(id, key)| {
            !id.is_empty()
                && id.bytes().all(|b| b.is_ascii_digit())
                && !key.is_empty()
                && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        });
        if !token_ok {
            return Err(at("bot_token", "봇 토큰 형식이 올바르지 않습니다. (예: 123456:ABC-def_123)"));
        }
        if self.chat_id.parse::<i64>().is_err() {
            return Err(at("chat_id", "Chat ID는 숫자여야 합니다."));
        }
        let hex = self.color.strip_prefix('#').is_some_and(|h| h.len() == 6 && h.bytes().all(|b| b.is_ascii_hexdigit()));
        if !hex {
            self.color = PALETTE[index % PALETTE.len()].into();
        }
        Ok(())
    }
}

impl Config {
    /// 예전 형식을 옮긴다: v2 단일 대화방 → 탭 하나, 공통 토큰 → 토큰이 빈 탭마다. 바뀌었으면 true.
    pub fn migrate(&mut self) -> bool {
        let token = std::mem::take(&mut self.bot_token);
        let legacy = std::mem::take(&mut self.chat_id);
        let mut changed = false;
        if !legacy.is_empty() && self.targets.is_empty() {
            self.targets.push(Target { id: "t1".into(), name: "내 봇방".into(), chat_id: legacy, color: PALETTE[0].into(), ..Default::default() });
            changed = true;
        }
        for t in self.targets.iter_mut().filter(|t| t.bot_token.is_empty() && !token.is_empty()) {
            t.bot_token = token.clone();
            changed = true;
        }
        changed
    }

    pub fn target(&self, id: &str) -> Result<&Target, String> {
        self.targets.iter().find(|t| t.id == id).ok_or_else(|| "없는 대화방입니다. 설정을 확인하세요.".into())
    }
}

/// getChat 결과 중 표시와 열기에 쓰는 것.
#[derive(Clone, Debug)]
pub struct ChatInfo {
    pub title: String,
    pub kind: String,
    pub username: Option<String>,
}

/// 파일 이름과 크기로 (API 메서드, multipart 필드 이름)을 고른다.
pub fn method_for(name: &str, len: usize) -> (&'static str, &'static str) {
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" | "png" | "webp" if len <= MAX_PHOTO => ("sendPhoto", "photo"),
        "gif" => ("sendAnimation", "animation"),
        _ => ("sendDocument", "document"),
    }
}

/// 네트워크 실패(저장은 허용)와 텔레그램의 거절(저장 차단)을 구분한다.
#[derive(Debug)]
pub enum TgError {
    Net(String),
    Api(String),
}

impl From<TgError> for String {
    fn from(e: TgError) -> String {
        match e {
            TgError::Net(m) | TgError::Api(m) => m,
        }
    }
}

/// 오류 메시지에서 URL(봇 토큰 포함)을 제거한다.
fn net_err(e: reqwest::Error) -> TgError {
    TgError::Net(format!("텔레그램에 연결할 수 없습니다. 인터넷 연결을 확인하세요. ({})", e.without_url()))
}

/// 텔레그램 description을 사용자가 할 일이 보이는 문장으로 바꾼다.
fn friendly(desc: &str) -> String {
    let d = desc.to_ascii_lowercase();
    if d.contains("unauthorized") || (d.contains("not found") && !d.contains("chat")) {
        "봇 토큰이 거부되었습니다. BotFather에서 받은 토큰을 확인하세요.".into()
    } else if d.contains("chat not found") {
        "대화방을 찾을 수 없습니다. Chat ID를 확인하고, 봇에게 먼저 /start를 보내세요.".into()
    } else if d.contains("kicked") || d.contains("not a member") {
        "봇이 대화방에서 내보내졌습니다. 다시 초대하세요.".into()
    } else if d.contains("not enough rights") || d.contains("have no rights") {
        "봇에게 이 대화방에 보낼 권한이 없습니다.".into()
    } else if d.contains("blocked") {
        "봇이 차단되어 있습니다. 텔레그램에서 봇 차단을 해제하세요.".into()
    } else if d.contains("too large") {
        "파일이 너무 커서 텔레그램이 거부했습니다.".into()
    } else {
        format!("텔레그램 오류: {desc}")
    }
}

async fn call(client: &Client, token: &str, method: &str, form: Option<Form>) -> Result<Value, TgError> {
    let url = format!("https://api.telegram.org/bot{token}/{method}");
    let req = match form {
        Some(f) => client.post(url).multipart(f),
        None => client.get(url),
    };
    let v: Value = req.send().await.map_err(net_err)?.json().await.map_err(net_err)?;
    if v["ok"] == true {
        Ok(v["result"].clone())
    } else {
        Err(TgError::Api(friendly(v["description"].as_str().unwrap_or("unknown"))))
    }
}

pub async fn get_username(client: &Client, token: &str) -> Result<String, TgError> {
    let me = call(client, token, "getMe", None).await?;
    me["username"].as_str().map(str::to_string).ok_or_else(|| TgError::Api("봇 username이 없습니다.".into()))
}

/// 대화방 정보. 표시 이름: 그룹은 title, 개인 대화는 이름(없으면 @username).
pub async fn get_chat(client: &Client, token: &str, chat_id: &str) -> Result<ChatInfo, TgError> {
    let form = Form::new().text("chat_id", chat_id.to_string());
    let c = call(client, token, "getChat", Some(form)).await?;
    let name = [&c["first_name"], &c["last_name"]]
        .iter()
        .filter_map(|v| v.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let username = c["username"].as_str().map(str::to_string);
    let title = c["title"]
        .as_str()
        .map(str::to_string)
        .or((!name.is_empty()).then_some(name))
        .or(username.as_ref().map(|u| format!("@{u}")))
        .unwrap_or_else(|| chat_id.to_string());
    Ok(ChatInfo { title, kind: c["type"].as_str().unwrap_or("private").to_string(), username })
}

/// 보내는 메시지 공통 필드. 내가 나에게 보내는 것이므로 텔레그램 알림(소리·팝업)을 띄우지 않는다.
fn silent(chat_id: &str) -> Form {
    Form::new().text("chat_id", chat_id.to_string()).text("disable_notification", "true")
}

pub async fn send_text(client: &Client, token: &str, chat_id: &str, text: String) -> Result<(), String> {
    if text.chars().count() > MAX_TEXT {
        // 메시지 한도를 넘으면 txt 파일로 보낸다
        return send_file(client, token, chat_id, "text.txt", Bytes::from(text), |_, _| {}).await;
    }
    let form = silent(chat_id).text("text", text);
    Ok(call(client, token, "sendMessage", Some(form)).await.map(drop)?)
}

/// 파일 전송. `progress(sent, total)`은 청크(64KB)를 내보낼 때마다 호출된다.
pub async fn send_file(
    client: &Client,
    token: &str,
    chat_id: &str,
    name: &str,
    data: Bytes,
    progress: impl Fn(usize, usize) + Clone + Send + Sync + 'static,
) -> Result<(), String> {
    if data.len() > MAX_UPLOAD {
        return Err(format!("{name}: 50MB를 넘는 파일은 봇으로 보낼 수 없습니다."));
    }
    let (method, field) = method_for(name, data.len());
    let result = upload(client, token, chat_id, method, field, name, data.clone(), progress.clone()).await;
    match result {
        // 사진으로 거부되면(해상도·형식) 문서로 다시 보낸다
        Err(_) if method == "sendPhoto" => {
            upload(client, token, chat_id, "sendDocument", "document", name, data, progress).await
        }
        r => r,
    }
}

async fn upload(
    client: &Client,
    token: &str,
    chat_id: &str,
    method: &str,
    field: &'static str,
    name: &str,
    data: Bytes,
    progress: impl Fn(usize, usize) + Send + Sync + 'static,
) -> Result<(), String> {
    let total = data.len();
    let chunks = (0..total.div_ceil(CHUNK)).map(move |i| {
        let end = ((i + 1) * CHUNK).min(total);
        progress(end, total);
        Ok::<_, std::io::Error>(data.slice(i * CHUNK..end))
    });
    let body = Body::wrap_stream(futures_util::stream::iter(chunks));
    let part = Part::stream_with_length(body, total as u64).file_name(name.to_string());
    let form = silent(chat_id).part(field, part);
    Ok(call(client, token, method, Some(form)).await.map(drop)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_method() {
        assert_eq!(method_for("a.JPG", 10), ("sendPhoto", "photo"));
        assert_eq!(method_for("a.png", MAX_PHOTO + 1), ("sendDocument", "document"));
        assert_eq!(method_for("a.gif", 10), ("sendAnimation", "animation"));
        assert_eq!(method_for("a.zip", 10), ("sendDocument", "document"));
        assert_eq!(method_for("noext", 10), ("sendDocument", "document"));
    }

    #[test]
    fn validates_target() {
        let mut t = Target { id: "a".into(), name: "  이름 ".into(), chat_id: " -100123 ".into(), bot_token: " 123:AB_c-9 ".into(), color: "red".into() };
        assert!(t.validate(1).is_ok());
        assert_eq!((t.name.as_str(), t.chat_id.as_str(), t.bot_token.as_str(), t.color.as_str()), ("이름", "-100123", "123:AB_c-9", PALETTE[1]));
        for (token, chat, field) in [("", "1", "bot_token"), ("abc:x", "1", "bot_token"), ("123:", "1", "bot_token"), ("123:a b", "1", "bot_token"), ("123:a", "x1", "chat_id")] {
            let mut t = Target { id: "a".into(), chat_id: chat.into(), bot_token: token.into(), ..Default::default() };
            assert_eq!(t.validate(0).unwrap_err().field, Some(field), "{token} {chat}");
        }
        assert!(friendly("Unauthorized").contains("토큰"));
        assert!(friendly("Bad Request: chat not found").contains("/start"));
        assert!(friendly("Not Found").contains("토큰"));
        assert!(friendly("Forbidden: bot was kicked from the supergroup chat").contains("초대"));
        assert!(friendly("Bad Request: weird").starts_with("텔레그램 오류"));
    }

    #[test]
    fn migrates_old_configs() {
        // v2: 공통 토큰 + 단일 chat_id
        let mut c: Config = serde_json::from_str(r#"{"bot_token":"1:a","chat_id":"42","position":[1,2]}"#).unwrap();
        assert!(c.migrate());
        assert_eq!((c.targets[0].chat_id.as_str(), c.targets[0].bot_token.as_str()), ("42", "1:a"));
        let v = serde_json::to_value(&c).unwrap();
        assert!(v["chat_id"].is_null() && v["bot_token"].is_null() && v["position"].is_null(), "옛 필드는 다시 쓰지 않는다");
        // v3: 공통 토큰 + targets
        let mut c: Config = serde_json::from_str(r#"{"bot_token":"1:a","targets":[{"id":"x","chat_id":"5"}],"settings":{}}"#).unwrap();
        assert!(c.migrate());
        assert_eq!(c.targets[0].bot_token, "1:a");
        assert!(!c.migrate(), "두 번째는 바꿀 것이 없다");
        let mut c: Config = serde_json::from_str("{}").unwrap();
        assert!(!c.migrate() && c.targets.is_empty());
        assert_eq!(c.dock, Dock::default());
    }
}
