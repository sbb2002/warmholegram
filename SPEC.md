# Wormhole (Rust + Tauri) 구현 명세

기존 Python/PyQt5 앱(`../files`)을 Rust + Tauri v2로 다시 만든다.
목표 우선순위: **① 즉시 시작 ② 화려한 디자인 ③ 기존 기능 유지**. 사용자 본인만 쓰며 Windows 11 전용.

## 1. 기능 (기존 앱과 동일 + 개선)

| 기능 | 동작 |
|---|---|
| 드롭 전송 | 파일(여러 개) 또는 텍스트를 웜홀에 드롭 → 텔레그램 봇으로 전송 |
| 전송 방식 | jpg/jpeg/png/webp 이고 10MB 이하 → `sendPhoto` (실패 시 `sendDocument`로 재시도), gif → `sendAnimation`, 그 외 → `sendDocument`. 50MB 초과는 업로드 전에 오류 |
| 비동기 전송 | 전송 중에도 애니메이션은 절대 멈추지 않는다 (기존 앱의 핵심 버그) |
| 진행률 | 업로드 진행률을 이벤트로 받아 웜홀에 표시 |
| 이동 | 좌클릭 드래그로 창 이동 |
| 더블클릭 | 봇 대화창(`https://web.telegram.org/k/#@{bot_username}`) 열기 |
| 우클릭 | 설정창 열기 |
| 트레이 | 좌클릭: 보이기/숨기기 토글. 메뉴: 보이기 / 숨기기 / 설정 / 종료 |
| 설정 | bot token, chat id, 이미지 투명도(0.1~1.0), 회전 속도(0~20). 슬라이더는 저장 전에도 실시간 미리보기 |
| 첫 실행 | 토큰이나 chat id가 비어 있으면 설정창을 자동으로 연다 |

## 2. 시작 속도 규칙 (모든 작업자 공통)

- 프론트엔드: **프레임워크, 번들러, npm 의존성, 외부 폰트, 네트워크 요청 금지**. 순수 HTML/CSS/JS. `window.__TAURI__` 전역 API 사용 (`withGlobalTauri: true`).
- 첫 프레임은 `DOMContentLoaded` 직후 바로 그린다. 이미지 로드를 기다리지 않는다 (이미지 없이도 그려지는 절차적 웜홀 → 이미지가 준비되면 합성).
- 첫 프레임을 그린 뒤 `invoke('app_ready')`를 호출한다. Rust가 프로세스 시작부터 걸린 ms를 로그로 남긴다 (시작 속도 측정용).
- 네트워크 작업(getMe 등)은 창이 뜬 뒤 백그라운드에서 수행한다.
- Rust 릴리스 프로필: `lto`, `codegen-units=1`, `panic="abort"`, `strip`.

## 3. 디렉터리와 담당

```
wormhole-rs/
  SPEC.md
  ui/                 ← Codex 담당 (프론트엔드 전체)
    index.html        웜홀 위젯 (main 창)
    settings.html     설정창
    *.js, *.css
    assets/andromeda.jpg
  src-tauri/          ← Claude 담당 (Rust 백엔드, 설정, 빌드)
```

각자 자기 디렉터리만 수정한다. 아래 IPC 계약을 바꿔야 하면 SPEC.md에 먼저 기록한다.

## 4. 창 (Rust가 생성)

| label | 파일 | 크기 | 속성 |
|---|---|---|---|
| `main` | `index.html` | 220×220 | 투명, 테두리 없음, 항상 위, 작업표시줄 숨김, 크기 고정, 그림자 없음, `dragDropEnabled: false`(HTML5 DnD 사용), 시작 위치는 주 모니터 우측 하단 |
| `settings` | `settings.html` | 420×560 | 투명, 테두리 없음, 크기 고정, 화면 중앙. 요청할 때마다 생성하고, 이미 있으면 포커스만 |

- 두 창 모두 투명하다. 배경 칠은 프론트엔드가 결정한다 (`html, body { background: transparent }`).
- 창 이동: `mousedown`(좌클릭) 시 `__TAURI__.window.getCurrentWindow().startDragging()`.
  `data-tauri-drag-region`은 사용하지 않는다 (더블클릭하면 최대화되기 때문).
- 설정창 닫기 버튼: `getCurrentWindow().close()`.

## 5. IPC 계약

### 5.1 Commands (`__TAURI__.core.invoke`)

```ts
type Settings = { image_opacity: number; rotation_speed: number };   // 0.1~1.0, 0~20 (회전 속도는 60fps 기준 프레임당 회전 각도)
type Config   = { bot_token: string; chat_id: string; settings: Settings };

invoke('app_ready'): void                       // 첫 프레임을 그린 뒤 1회
invoke('get_config'): Config                    // 없으면 기본값 (빈 토큰, 0.95, 2)
invoke('save_config', { config: Config }): void // 검증 실패 시 reject(string). 성공하면 'settings-changed'를 emit
invoke('send_text', { text: string }): void     // 실패 시 reject(string: 사용자에게 보여줄 메시지)
invoke('send_file', bytes: Uint8Array, { headers: { 'x-name': encodeURIComponent(fileName), 'x-id': id } }): void
                                                // raw body. id는 프론트엔드가 정하는 고유 문자열(진행률 매칭용). 실패 시 reject(string)
invoke('open_chat'): void                       // 봇 대화창 열기. 실패 시 reject(string)
invoke('open_settings'): void                   // 설정창 열기 또는 포커스
```

### 5.2 Events (`__TAURI__.event`)

| 이름 | 방향 | payload | 의미 |
|---|---|---|---|
| `settings-changed` | Rust → 모든 창 | `Settings` | 저장 완료 |
| `settings-preview` | settings 창 → main | `Settings` | 슬라이더 실시간 미리보기 (settings 창이 `emitTo('main', …)`). 저장하지 않고 닫으면 저장된 값으로 다시 preview를 보낸다 |
| `send-progress` | Rust → main | `{ id: string, sent: number, total: number }` | 업로드 진행률. 약 64KB마다 |

### 5.3 드롭 처리 (프론트엔드)

- `dragenter`/`dragover`: `preventDefault()`, 흡입 상태 연출.
- `drop`: `dataTransfer.files`가 있으면 파일마다 `arrayBuffer()` → `send_file`. 없으면 `getData('text/plain')` → `send_text`.
- 여러 파일은 동시에 보내도 된다 (Rust가 병렬로 처리).
- 결과(성공/실패 메시지)는 위젯 안에서 연출한다. OS 알림은 사용하지 않는다.

## 6. 디자인 요구 (Codex 재량)

- 기존 모티프를 유지한다: 회전하는 안드로메다 은하를 원형으로 자른 이미지 + 보라/청색 글로우 테두리.
- 상태별 연출: **idle**(느린 회전, 숨쉬는 글로우) / **drag-over**(가속, 흡입 소용돌이, 밝아짐) / **sending**(진행률 링, 빨려 들어가는 파티클) / **success**(섬광 후 수축) / **error**(붉은 일렁임 + 짧은 메시지).
- 220×220 창 안에서 효과가 잘리지 않게 한다 (웜홀 본체는 약 150px, 나머지는 글로우 공간).
- 설정창: 위젯과 같은 우주 테마. 어두운 반투명 패널, 커스텀 타이틀바와 닫기 버튼, 슬라이더 실시간 반영, 저장 시 검증 오류 표시.
- 성능: `requestAnimationFrame` 사용. 창이 숨겨지면(`visibilitychange`) 루프를 멈춘다. idle 상태에서 CPU/GPU 사용을 낮게 유지한다.

## 7. 백엔드 세부 (Claude)

- 설정 파일: `%APPDATA%/<identifier>/config.json`. 형식은 `Config`와 같은 JSON.
- 검증: token은 `^\d+:[\w-]+$`, chat_id는 정수(음수 허용). 빈 값은 "미설정"으로 취급한다.
- HTTP: reqwest(rustls), 연결 타임아웃 10초, 전체 타임아웃 5분.
- 봇 username: 시작할 때와 저장할 때 백그라운드로 `getMe`를 호출해 캐시한다. `open_chat` 시점에 캐시가 없으면 그때 조회한다.
- 오류 메시지는 텔레그램 `description`을 그대로 전달한다.

---

## 8. v2: 기존 봇방 연결 + UX 동작 설계

저장소 루트(`files/`)에 `ui/`(Codex)와 `src-tauri/`(Claude)가 있다. 이 절은 5~7절보다 우선한다.

### 8.1 원칙

1. **한 동작에 한 결과, 즉시 피드백.** 모든 입력은 100ms 안에 위젯에 반응이 보인다.
2. **실수해도 안전.** 잘못 놓은 항목(폴더, 50MB 초과)은 업로드 전에 거절하고, 실패한 전송은 클릭 한 번으로 재시도한다.
3. **방해하지 않는다.** 포커스를 뺏지 않고, 성공 연출은 짧게, OS 알림은 쓰지 않는다.
4. **상태는 위젯이 말한다.** 미설정, 전송 중, 실패 대기 같은 상태가 위젯만 봐도 구분된다.

### 8.2 입력 → 동작

| 입력 | 동작 |
|---|---|
| 파일/텍스트 드롭 | 바로 전송. 여러 개는 큐로 순차 전송하고 `2/5 · 37%`처럼 표시. 전송 중에 또 드롭하면 큐 뒤에 추가 |
| **Ctrl+V** (위젯에 포커스가 있을 때) | 클립보드의 이미지/파일/텍스트를 전송. 캡처한 스크린샷은 `screenshot-YYYYMMDD-HHmmss.png`라는 이름으로 사진 전송 |
| 좌클릭 드래그 | 창 이동. 위치는 Rust가 기억해서 다시 켜도 같은 자리 (화면 밖이면 기본 위치) |
| 단일 클릭 | 실패 대기 항목이 있으면 **재시도**, 없으면 아무 일도 하지 않음 (드래그·더블클릭과 구분: 움직임 < 4px, 두 번째 클릭이 300ms 안에 없을 때) |
| 더블클릭 | **기존 봇 대화방 열기.** Telegram Desktop이 있으면 `tg://resolve?domain=<bot>`, 없으면 `web.telegram.org` |
| 우클릭 | 네이티브 컨텍스트 메뉴: 대화방 열기 / 설정 / 숨기기 / 종료 (`invoke('show_menu')`) |
| 호버 | 살짝 밝아지고, 600ms 뒤 한 줄 힌트: `놓아서 전송 · 더블클릭 대화방` (상태 메시지가 있으면 그것을 우선) |
| exe 다시 실행 | 새 인스턴스를 띄우지 않는다. 기존 위젯을 보이게 하고 `summon` 연출 |

### 8.3 상태와 피드백

| 상태 | 조건 | 보이는 것 |
|---|---|---|
| unconfigured | 토큰/채팅 미설정 | 채도가 낮은 웜홀 + `설정 필요`. 드롭이나 Ctrl+V를 하면 전송 대신 설정창을 열고 `먼저 설정을 마쳐 주세요` |
| idle | 기본 | 기존 연출 |
| drag-over | 드래그 진입 | 가속 + 흡입 |
| sending | 큐 진행 중 | 진행률 링 + `n/m · p%` |
| success | 큐가 오류 없이 끝남 | 섬광 + `✓ 3개 전송` 1.4초 |
| failed | 큐가 끝났고 실패 항목이 있음 | 붉은 일렁임 + 메시지 6초, 이후에는 **작은 붉은 배지(실패 개수)가 남는다.** 클릭하면 재시도하고, 재시도에 성공하면 배지가 사라진다 |
| summon | 재실행 시 | 짧게 커졌다 돌아오는 펄스 |

- 폴더를 드롭하면(크기 0이고 `type`이 빈 항목이며 읽기 실패) 그 항목만 `폴더는 보낼 수 없어요`로 실패 처리하고, 나머지는 보낸다.
- 오류 메시지는 백엔드가 사람이 읽을 수 있는 한국어로 준다. 프론트엔드는 그대로 표시한다.

### 8.4 설정창

- 열면 **연결 카드**를 보여 준다: `invoke('get_connection')` → `@bot_name ↔ 채팅 이름` (조회 중 / 연결됨 / 오류 3상태).
- **Windows 시작 시 자동 실행** 토글 (`Config.autostart`).
- 저장하면 Rust가 텔레그램으로 연결을 확인한다.
  - 텔레그램이 거절하면(잘못된 토큰, 대화 없음) 저장하지 않고 reject 메시지를 해당 필드 근처에 표시한다.
  - 네트워크 오류면 저장은 하고 `warning`을 표시한다.
  - 성공하면 연결 카드를 갱신해 0.8초 보여 준 뒤 창을 닫는다.

### 8.5 IPC 변경 사항

```ts
type Config = { bot_token: string; chat_id: string; autostart: boolean; settings: Settings };
type Connection = { bot_username: string; chat_title: string };
type SaveResult = { connection: Connection | null; warning: string | null };

invoke('save_config', { config }): SaveResult   // 변경: 연결 확인 포함. 텔레그램 거절이나 형식 오류는 reject(string)
invoke('get_connection'): Connection            // 신규. 미설정이나 오류는 reject(string)
invoke('show_menu'): void                       // 신규. 커서 위치에 네이티브 메뉴
invoke('is_configured'): boolean                // 신규. 위젯의 unconfigured 상태용 (settings-changed 이후에도 다시 호출)
```

| 이벤트 | 방향 | payload | 의미 |
|---|---|---|---|
| `summon` | Rust → main | 없음 | exe 재실행 또는 트레이에서 보이기 |
| `settings-changed` | Rust → 모든 창 | `Settings` | (기존과 같음) 저장 완료. main은 이때 `is_configured`를 다시 확인 |
