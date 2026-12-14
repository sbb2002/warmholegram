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

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Settings {
    pub image_opacity: f64,
    pub rotation_speed: f64,
}

impl Default for Settings {
    fn default() -> Self {
        Self { image_opacity: 0.95, rotation_speed: 2.0 }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub bot_token: String,
    pub chat_id: String,
    pub autostart: bool,
    pub settings: Settings,
    /// 위젯 위치(논리 좌표). 프론트엔드는 다루지 않는다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<[f64; 2]>,
}

impl Config {
    pub fn is_configured(&self) -> bool {
        !self.bot_token.is_empty() && !self.chat_id.is_empty()
    }

    /// 공백 제거, 형식 검사, 슬라이더 값 범위 고정.
    pub fn validate(&mut self) -> Result<(), String> {
        self.bot_token = self.bot_token.trim().to_string();
        self.chat_id = self.chat_id.trim().to_string();
        let token_ok = self.bot_token.split_once(':').is_some_and(|(id, key)| {
            !id.is_empty()
                && id.bytes().all(|b| b.is_ascii_digit())
                && !key.is_empty()
                && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        });
        if !token_ok {
            return Err("봇 토큰 형식이 올바르지 않습니다. (예: 123456:ABC-def_123)".into());
        }
        if self.chat_id.parse::<i64>().is_err() {
            return Err("Chat ID는 숫자여야 합니다.".into());
        }
        let s = &mut self.settings;
        s.image_opacity = s.image_opacity.clamp(0.1, 1.0);
        s.rotation_speed = s.rotation_speed.clamp(0.0, 20.0);
        Ok(())
    }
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

/// 대화방 표시 이름: 그룹은 title, 개인 대화는 이름(없으면 @username).
pub async fn get_chat_title(client: &Client, token: &str, chat_id: &str) -> Result<String, TgError> {
    let form = Form::new().text("chat_id", chat_id.to_string());
    let c = call(client, token, "getChat", Some(form)).await?;
    let name = [&c["first_name"], &c["last_name"]]
        .iter()
        .filter_map(|v| v.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    Ok(c["title"]
        .as_str()
        .map(str::to_string)
        .or((!name.is_empty()).then_some(name))
        .or(c["username"].as_str().map(|u| format!("@{u}")))
        .unwrap_or_else(|| chat_id.to_string()))
}

pub async fn send_text(client: &Client, cfg: &Config, text: String) -> Result<(), String> {
    if text.chars().count() > MAX_TEXT {
        // 메시지 한도를 넘으면 txt 파일로 보낸다
        return send_file(client, cfg, "text.txt", Bytes::from(text), |_, _| {}).await;
    }
    let form = Form::new().text("chat_id", cfg.chat_id.clone()).text("text", text);
    Ok(call(client, &cfg.bot_token, "sendMessage", Some(form)).await.map(drop)?)
}

/// 파일 전송. `progress(sent, total)`은 청크(64KB)를 내보낼 때마다 호출된다.
pub async fn send_file(
    client: &Client,
    cfg: &Config,
    name: &str,
    data: Bytes,
    progress: impl Fn(usize, usize) + Clone + Send + Sync + 'static,
) -> Result<(), String> {
    if data.len() > MAX_UPLOAD {
        return Err(format!("{name}: 50MB를 넘는 파일은 봇으로 보낼 수 없습니다."));
    }
    let (method, field) = method_for(name, data.len());
    let result = upload(client, cfg, method, field, name, data.clone(), progress.clone()).await;
    match result {
        // 사진으로 거부되면(해상도·형식) 문서로 다시 보낸다
        Err(_) if method == "sendPhoto" => {
            upload(client, cfg, "sendDocument", "document", name, data, progress).await
        }
        r => r,
    }
}

async fn upload(
    client: &Client,
    cfg: &Config,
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
    let form = Form::new().text("chat_id", cfg.chat_id.clone()).part(field, part);
    Ok(call(client, &cfg.bot_token, method, Some(form)).await.map(drop)?)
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
    fn validates_config() {
        let mut c = Config {
            bot_token: " 123:AB_c-9 ".into(),
            chat_id: "-100123".into(),
            settings: Settings { image_opacity: 5.0, rotation_speed: -1.0 },
            ..Default::default()
        };
        assert!(c.validate().is_ok());
        assert_eq!(c.bot_token, "123:AB_c-9");
        assert_eq!(c.settings, Settings { image_opacity: 1.0, rotation_speed: 0.0 });
        for (t, id) in [("", "1"), ("abc:x", "1"), ("123:", "1"), ("123:a b", "1"), ("123:a", "x1")] {
            let mut c = Config { bot_token: t.into(), chat_id: id.into(), ..Default::default() };
            assert!(c.validate().is_err(), "{t} {id}");
        }
        assert!(friendly("Unauthorized").contains("토큰"));
        assert!(friendly("Bad Request: chat not found").contains("/start"));
        assert!(friendly("Not Found").contains("토큰"));
        assert!(friendly("Bad Request: weird").starts_with("텔레그램 오류"));
        // 빈 설정 파일 / 일부 필드만 있는 파일도 읽힌다
        let c: Config = serde_json::from_str(r#"{"bot_token":"1:a"}"#).unwrap();
        assert!(!c.is_configured());
        assert_eq!(c.settings, Settings::default());
    }
}
