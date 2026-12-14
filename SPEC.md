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

---

## 9. v3: 캐비넷(색인 탭) — 여러 대화방

이 절은 1~8절보다 우선한다. 목업: https://claude.ai/artifact/HsZcsmSBEHRZ7XQaUyCXj8
원형 위젯 하나를 **화면 가장자리에 붙은 색인 탭 묶음**으로 바꾼다. 탭 하나가 대화방 하나다.
봇은 하나(토큰 하나)이고, 같은 봇이 들어가 있는 대화방(개인 대화, 그룹, 채널)을 탭으로 여러 개 둔다.
받기(화이트홀)는 이번 범위가 아니다 (9.8 참조).

### 9.1 사용 시나리오 — 정상

| # | 상황 | 사용자가 하는 일 | 앱이 하는 일 |
|---|---|---|---|
| N1 | 처음 설치 | exe 실행 | 화면 오른쪽 끝 가운데에 `+` 탭 하나만 보이고 설정창이 열린다. 토큰을 넣고, 대화방(Chat ID)을 추가하고 저장하면 Chat ID마다 텔레그램 대화방 이름을 받아 와 탭 이름으로 채운다. 설정창이 닫히고 탭이 생긴다 |
| N2 | v2에서 업데이트 | 새 exe 실행 | 기존 `bot_token`·`chat_id`를 탭 하나(`내 봇방`, 보라)로 옮긴다. 설정창 없이 바로 쓴다 |
| N3 | 파일 하나 보내기 | 탐색기에서 파일을 끌어 화면 끝으로 가져간다 | 커서가 닿은 높이의 탭이 펼쳐지며 블랙홀이 열리고 대화방 이름과 `놓으면 바로 보냅니다`를 보여 준다. 놓으면 빨려 들어가고, 탭이 진행률 링으로 접혔다가 `✓ 1개 보냄` 잔광을 보인 뒤 띠로 돌아간다 |
| N4 | 여러 파일 | 5개를 한 번에 놓는다 | 그 탭 큐에 넣고 순서대로 보내며 `2/5 · 37%`로 표시한다. 전송 중 같은 탭에 또 놓으면 큐 뒤에 붙는다 |
| N5 | 두 대화방에 동시에 | A 탭에 놓고, 전송 중에 B 탭에 놓는다 | 탭마다 큐가 따로 있어 동시에 진행한다. 다른 탭은 그대로 쓸 수 있다 |
| N6 | 텍스트·링크 | 브라우저에서 글자를 선택해 끌어 놓는다 | 메시지로 보낸다. 4096자를 넘으면 `text.txt`로 보낸다 |
| N7 | 캡처 붙여넣기 | 탭을 한 번 클릭하고(창에 포커스) Ctrl+V | 마우스가 올라가 있는 탭(없으면 마지막으로 클릭한 탭)으로 보낸다. 캡처 이미지는 `screenshot-YYYYMMDD-HHmmss.png`로 사진 전송 |
| N8 | 대화방 확인 | 탭을 더블클릭 | 그 대화방을 연다 (9.5 열기 규칙) |
| N9 | 탭 확인 | 띠 위에 마우스를 올린다 | 150ms 안에 탭이 이름표 상태로 미끄러져 나온다. 벗어나면 300ms 뒤 접힌다 |
| N10 | 캐비넷 옮기기 | 탭을 위아래로 끈다 (4px 이상) | 가장자리를 따라 세로로만 움직인다. 놓은 높이를 기억한다. 좌우 변경은 설정창에서 |
| N11 | 대화방 추가·정리 | 우클릭 → 설정 | 대화방 목록에서 추가·삭제·순서 변경·이름·색을 바꾼다. 최대 8개 |
| N12 | 잠깐 치우기 | 우클릭 → 숨기기, 또는 트레이 클릭 | 캐비넷을 숨긴다. 트레이 클릭이나 exe 재실행으로 다시 나타나며 짧은 펄스 연출 |
| N13 | 컴퓨터 켜자마자 | 자동 실행이 켜져 있음 | 로그인 시 바로 가장자리에 떠 있다 |

### 9.2 사용 시나리오 — 오류

| # | 상황 | 앱이 하는 일 |
|---|---|---|
| E1 | 설정 전에 파일을 놓음 | `+` 탭이 받아서 `먼저 설정을 마쳐 주세요`를 보이고 설정창을 연다. 보내지 않는다 |
| E2 | 토큰이 틀림 | 저장 시 텔레그램 확인에서 거절 → 저장하지 않고 토큰 칸 아래에 `봇 토큰이 거부되었습니다…` |
| E3 | 대화방 하나가 잘못됨 (없는 ID, 봇이 안 들어감) | 저장하지 않고 그 대화방 행에 이유를 표시한다 (`대화방을 찾을 수 없습니다… /start`). 다른 행은 정상 표시 |
| E4 | 저장할 때 인터넷 끊김 | 저장은 하고 `연결은 확인하지 못했지만 저장했습니다` 경고. 이름이 빈 탭은 `대화방 1`처럼 임시 이름 |
| E5 | 보내는 중 인터넷 끊김·텔레그램 오류 | 그 항목만 실패. 큐는 계속 진행. 끝나면 탭에 붉은 배지(실패 개수)가 남고, 탭이 6초 동안 이유를 보여 준다. **배지를 클릭하면 재시도**, 성공하면 배지가 사라진다 |
| E6 | 봇이 그룹에서 내보내짐·차단됨 | 실패로 처리하고 `봇이 대화방에서 내보내졌습니다. 다시 초대하세요` 같은 할 일을 보여 준다 (재시도 배지에 남는다: 다시 초대한 뒤 클릭) |
| E7 | 폴더·50MB 초과 | 업로드 전에 그 항목만 거절 (`폴더는 보낼 수 없어요`, `50MB 이하의 파일만…`). 다시 보내도 실패하므로 배지에 넣지 않는다 |
| E8 | 탭 사이 틈에 놓음 | 틈이 없다: 드롭 판정은 탭마다 세로 구간을 나눠 가지므로 커서 높이에 가장 가까운 탭이 받는다 |
| E9 | 끌다가 그냥 지나감 | 커서가 캐비넷을 벗어나면 300ms 뒤 접힌다. 아무것도 보내지 않는다 |
| E10 | 모니터 해상도 변경·분리 | 시작할 때와 다시 보이기를 할 때 주 모니터 작업 영역 가장자리에 다시 붙인다. 저장된 높이는 작업 영역 높이 비율로 저장해서 해상도가 바뀌어도 비슷한 자리 |
| E11 | 최대화 창의 스크롤바와 겹침 | 접힌 띠는 26px만 차지한다. 거슬리면 설정에서 왼쪽으로 옮기거나 높이를 바꾼다 |
| E12 | 설정 파일이 깨짐 | 기존처럼 `config.broken.json`으로 보존하고 기본값으로 시작(E1 흐름) |
| E13 | 대화방을 삭제했는데 그 탭에 실패 배지가 남아 있었음 | 탭과 함께 실패 항목도 버린다 |
| E14 | 대화방 열기 실패 (네트워크) | 그 탭에 6초 동안 이유 표시 |

### 9.3 기능 명세 — 캐비넷 창 (`main`)

| 항목 | 내용 |
|---|---|
| 위치 | 주 모니터 작업 영역의 `side`(right/left) 가장자리에 딱 붙는다. 세로 중심 = 작업 영역 높이 × `dock.y`(0~1, 기본 0.5) |
| 크기 | 창 폭은 **340px 고정**이다 (폭을 바꾸면 WebView2가 늦게 따라와 깜빡인다). `invoke('layout', {width, height})`의 width는 가장자리에서부터 **마우스를 받는 폭**(접힘 34 / 펼침 340)이고, Rust가 30ms마다 커서 위치를 보고 그 밖에서는 창이 클릭을 통과시킨다(`set_ignore_cursor_events`). 드래그 중에도 같은 방식으로 드롭을 받는다. height는 창 높이 |
| 펼치기 | `mouseenter`·`dragenter`에서 바로 넓히고, 벗어나면 300ms 뒤 좁힌다. 높이는 탭 목록 높이 + 펼친 패널 여유(160px)로 고정해서 펼칠 때 세로 크기는 바뀌지 않게 한다 |
| 탭 상태 | rest(띠) / peek(이름표, 호버) / drag-over(블랙홀) / sending(진행률 링, `n/m · p%`) / success(체크, 1.2초) / failed(붉은 배지 + 이유 6초, 이후 배지만) / unconfigured(`+` 탭 하나) |
| 입력 | 드롭 → 커서 높이의 탭으로 전송. 클릭 → 포커스(Ctrl+V 대상 지정). 배지 클릭 → 재시도. 더블클릭 → 대화방 열기. 세로 드래그 → `invoke('move_dock', {y})` (y = 커서 `screenY`, 프레임당 1회로 제한). 우클릭 → `invoke('show_menu', {target})` |
| 대기 연출 | 애니메이션 없음(CPU 0). 블랙홀 회전은 펼쳐졌을 때만. `settings.rotation_speed`는 블랙홀 회전 속도, `settings.image_opacity`는 접힌 탭의 불투명도 |

### 9.3.1 v3.2 디자인 수정 (사용자 검수 반영)

- 호버·클릭·드래그 모두 같은 **서랍 팝업**(약 230×210, 블랙홀 약 145px)을 연다. 이름표만 나오는 peek 상태는 없앤다.
- 서랍은 손잡이 크기에서 자라나며(200~240ms), 손잡이는 서랍 앞쪽(오른쪽 도킹이면 왼쪽)으로 함께 나온다. 내용은 동작 후반에 나타난다.
- 아코디언: 열린 서랍만 높이를 차지하고 다른 손잡이는 위아래로 밀려나 드래그 중에도 닿을 수 있다. 전체 높이는 일정하다.
- 보내는 메시지는 `disable_notification`으로 보내 텔레그램 알림(소리·팝업)을 띄우지 않는다.

### 9.4 기능 명세 — 설정창

- 연결 영역: 토큰 입력, 그 아래 `@bot_username` (조회 중 / 연결됨 / 오류).
- **대화방 목록**: 행마다 색 점(클릭하면 6색 팔레트 순환), 이름(비우면 저장 시 텔레그램 이름으로 채움), Chat ID, 상태(연결됨 · 그룹/채널/개인 / 오류 이유), 위·아래 이동, 삭제. 아래에 `+ 대화방 추가` (최대 8개).
- 캐비넷 위치: 오른쪽 / 왼쪽.
- 기존 슬라이더 2개(이름을 `접힌 탭 불투명도`, `블랙홀 회전 속도`로), 자동 실행 토글.
- 저장 결과: 성공 → 연결 상태를 0.8초 보여 주고 닫기. 경고 → 경고를 보이고 열어 둔다. 거절 → `SaveError`의 `target`이 있으면 그 행에, 없으면 토큰 칸 아래에 표시.
- Chat ID 찾는 법 안내 한 줄: `봇에게 /start를 보낸 뒤 @userinfobot 등으로 ID 확인`.

### 9.5 기능 명세 — 백엔드

- 설정 형식 (v3):
  ```ts
  type Target   = { id: string; name: string; chat_id: string; color: string };  // id는 프론트엔드가 만드는 고유 문자열
  type Dock     = { side: 'right' | 'left'; y: number };                           // y: 0~1
  type Config   = { bot_token: string; targets: Target[]; dock: Dock; autostart: boolean; settings: Settings };
  ```
  v2 파일(`chat_id`가 최상위에 있고 `targets`가 비어 있음)을 읽으면 `[{id:'t1', name:'내 봇방', chat_id, color:'#8b7bff'}]`로 옮긴다. 기존 `position`은 버린다.
- 검증: 토큰 형식, 대화방 1~8개, Chat ID 정수, id 중복 없음, 색은 `#rrggbb`(아니면 기본색), 이름은 공백 제거 후 최대 32자.
- 연결 확인(`save_config`, `get_connection`): getMe와 대화방마다 getChat을 동시에 호출한다. 대화방 정보(종류, 공개 username)는 캐시해 열기에 쓴다.
- 대화방 열기 규칙: 개인 대화 → 봇 username, 공개 그룹·채널 → 그 username, 비공개 그룹·채널 → `https://web.telegram.org/k/#<chat_id>`. username이 있으면 Telegram Desktop 설치 시 `tg://resolve?domain=`, 없으면 `https://web.telegram.org/k/#@<name>`.
- 오류 문구 추가: `kicked` → `봇이 대화방에서 내보내졌습니다. 다시 초대하세요.`, `not enough rights` → `봇에게 이 대화방에 보낼 권한이 없습니다.`
- `dock.y`는 `move_dock`이 멈추고 600ms 뒤 저장한다 (v2 위치 저장과 같은 방식).

### 9.6 IPC (v3)

```ts
type ChatStatus = { id: string; title: string; kind: 'private'|'group'|'supergroup'|'channel'; error: string | null };
type Connection = { bot_username: string; chats: ChatStatus[] };
type SaveResult = { connection: Connection | null; warning: string | null };
type SaveError  = { message: string; target: string | null };        // save_config의 reject 값 (target = 문제 있는 Target.id)

invoke('get_config'): Config
invoke('save_config', { config }): SaveResult         // reject(SaveError). 성공 시 이름이 빈 탭은 채워진 상태로 저장
invoke('get_connection'): Connection                   // 토큰 오류는 reject(string). 대화방별 오류는 ChatStatus.error
invoke('is_configured'): boolean                       // 토큰 + 대화방 1개 이상
invoke('send_text', { target, text }): void
invoke('send_file', bytes, { headers: { 'x-name', 'x-id', 'x-target' } }): void
invoke('open_chat', { target }): void
invoke('show_menu', { target: string | null }): void   // 메뉴: "<이름> 열기"(target이 있을 때) / 설정 / 숨기기 / 종료
invoke('layout', { width, height }): void              // 9.3
invoke('move_dock', { y }): void                       // 세로 드래그. y = 커서 screenY (논리 px)
invoke('open_settings'), invoke('app_ready')           // 그대로
```

| 이벤트 | 방향 | payload | 의미 |
|---|---|---|---|
| `settings-changed` | Rust → 모든 창 | `Config` | **변경**: 전체 Config. main은 탭 목록을 다시 그린다 |
| `settings-preview` | settings → main | `Settings` | 그대로 |
| `send-progress` | Rust → main | `{id, sent, total}` | 그대로 |
| `summon` | Rust → main | 없음 | 그대로 |

### 9.7 담당

- Claude (`src-tauri/`): 설정 v3·이전, 검증, 여러 대화방 전송·열기·메뉴, `layout`·`move_dock` 창 배치, 연결 확인, 오류 문구, 테스트.
- Codex (`ui/`): 캐비넷 위젯 전체(탭 상태·블랙홀 연출·탭별 큐·드롭 구간 판정·세로 드래그·Ctrl+V 대상), 설정창 대화방 목록 편집 UI.

### 9.8 범위 밖 (다음 단계)

- 받기(화이트홀): 봇방에 들어온 파일을 PC로 내려받기. `getUpdates` 폴링이 필요하고 웹훅을 쓰는 다른 프로그램과 충돌할 수 있어 따로 설계한다.
- 대화방마다 다른 봇 토큰, 여러 모니터 중 선택.

---

## 10. v4: UI 마무리 — 탭 안 편집기, 테마 메뉴, 물리 블랙홀

이 절은 9절보다 우선한다.

### 10.1 결정

| 항목 | 결정 | 이유 |
|---|---|---|
| 트레이 | **제거** | 우클릭 메뉴에 Exit가 있고, 숨긴 캐비넷은 exe 재실행으로 불러온다. 숨기기 메뉴도 없앤다 |
| 설정창 | **제거** → 탭 안 편집기 | 설정이 그 탭 자리에서 바로 열린다 |
| 봇 토큰 | **대화방마다** (`Target.bot_token`) | 탭마다 토큰을 고칠 수 있어야 한다. v3의 공통 토큰은 각 탭으로 복사해 옮긴다 |
| 공통 설정 | 편집기 아래 한 줄: 자동 실행, 왼쪽/오른쪽 | 별도 창 없이 |
| 슬라이더 | 제거 (투명도·회전 속도) | 블랙홀은 물리 연출로 고정 |

### 10.2 우클릭 메뉴 (HTML, 테마)

손잡이나 서랍에서 우클릭하면 커서 옆에 어두운 유리 패널 메뉴: **Open this chatroom / Add new chatroom / Settings / Exit**.
`+` 탭(미설정)에서는 Add new chatroom과 Exit만. Esc·바깥 클릭으로 닫힌다. 메뉴가 떠 있는 동안은 마우스 영역 폭을 넓힌다.

- Open this chatroom → `open_chat`
- Add new chatroom → 새 탭(팔레트의 다음 색)을 만들고 바로 그 탭의 편집기를 연다. 저장 전에 닫으면 새 탭은 사라진다
- Settings → 그 탭의 서랍이 **옆으로 한 번 더 확장**되어 편집기가 된다
- Exit → `quit`

### 10.3 탭 편집기 (Settings)

서랍(블랙홀 영역)이 왼쪽으로 더 넓어지며 오른쪽 부분에 편집 칸이 나타난다. 왼쪽에 손잡이, 그다음 블랙홀(미리보기), 편집 칸, **맨 오른쪽 끝에 빨간 휴지통 버튼(서랍 높이를 꽉 채우는 세로 막대)**.

- 이름, Chat ID, Bot Token. Chat ID와 Bot Token 칸은 오른쪽 끝에 가림 눈 버튼(기본 가림).
- 손잡이 색: 팔레트 스와치 + 직접 고르기. 바꾸는 즉시 손잡이·서랍 테두리·블랙홀 강착원반 색조가 함께 바뀐다(미리보기, 저장 전에는 되돌릴 수 있음).
- 저장(Enter) / 취소(Esc). 저장하면 Rust가 텔레그램에 확인한다: 토큰·대화방이 거절되면 해당 칸 아래에 이유, 네트워크 문제면 저장하고 경고.
- 휴지통 → 서랍 안 확인 팝업 `"<이름>" 대화방을 지울까요?` [지우기] [취소]. 지우면 그 탭의 대기·실패 항목도 버린다.
- 공통 줄: 자동 실행 토글, 왼쪽/오른쪽.

### 10.4 블랙홀 연출

실제 블랙홀의 광학 효과를 반영하되 무섭지 않게 보정한다.
- **중력 렌즈**: 원반의 뒤쪽이 그림자 위아래로 휘어 보이는 고리 (인터스텔라 구도). 그림자 반지름 ≈ 2.6 rₛ.
- **광자 고리**: 그림자 가장자리의 얇고 밝은 고리.
- **도플러 비밍**: 다가오는 쪽 원반이 더 밝고 푸르게, 멀어지는 쪽은 어둡고 붉게. 회전에 따라 강도 차를 준다.
- **중력 적색편이**: 안쪽으로 갈수록 색이 따뜻해지고 어두워짐.
- 보정: 탭 색으로 색조, 그림자는 완전한 검정 대신 깊은 남보라, 부드러운 블룸, 기울기 약 75°(위에서 비스듬히), 날카로운 대비 피함.
- 구현: WebGL 프래그먼트 셰이더 또는 Canvas 2D 근사, 외부 의존성 없음. 서랍이 열려 있을 때만 그린다. 대기 중 GPU 0.

- 상태 모션(v4.2): `lens(host, color, state)`. 구도(기울기, 그림자, 도플러로 밝아지는 쪽)는 고정하고 **강착원반 고리만 회전**한다. 밝은 덩어리와 나선 무늬가 앞쪽 띠와 위·아래 렌즈 상에서 같은 위상으로 돈다. 케플러 차등회전이라 대기 때 바깥 고리는 8초, 안쪽 고리는 약 5.2초에 한 바퀴 돈다. 업로드 중에는 2.5배 빨라지고 실패하면 0.4배로 느려진다.
  - idle: 사건의 지평선과 헤일로가 숨 쉬듯 커졌다 작아진다.
  - sending: 원반 회전이 빨라지고 광자 고리가 밝아진다. 진행률은 블랙홀 둘레의 HUD 링으로 보여 준다. 이 링은 mewtype-scheduler bg-dome의 HUD를 참고했다.
    - 바깥 네 방향 눈금, 안쪽 실선, 진행 호와 그 끝의 흰 점, 회전하는 점선 링, 80% 이후 켜지는 분홍 호, 바깥 점 링으로 이루어진다.
    - 켜질 때 1.18배에서 1배로 수축한다.
    - 전송 크기를 아직 모를 때는 25% 길이의 호가 돈다.
  - failed: 중력파 잔물결이 퍼지고, 색이 로즈 톤으로 적색편이하며, 광자 고리가 깜빡인다.
  - 손잡이: 전송 중에는 막대가 아래에서 위로 탭 색으로 채워진다. 크기를 모를 때는 채움이 반복해서 차오른다.
  - 전송이 성공하면 손잡이가 깜빡인다. 그 탭에 커서를 올리거나 클릭하면 깜박임이 멈추고 원래대로 돌아간다.

### 10.5 IPC (v4)

```ts
type Target = { id; name; chat_id; bot_token; color };
type Config = { targets: Target[]; dock: { side: 'right'|'left'; y }; autostart: boolean };
invoke('get_config'): Config
invoke('save_target', { target }): { target: Target; bot_username: string|null; chat_kind: string|null; warning: string|null }
        // reject { message, field: 'bot_token'|'chat_id'|null }. 새 id면 추가(최대 8), 있으면 교체. 이름이 비면 대화방 이름으로
invoke('delete_target', { id }): void
invoke('set_prefs', { autostart, side }): { warning: string|null }
invoke('quit'): void
// 그대로: send_text, send_file, open_chat, layout, move_dock, app_ready
// 제거: save_config, get_connection, is_configured, show_menu, open_settings
```
- `layout` 폭 상한 560. 창 폭은 560 고정 (마우스 영역만 layout 폭).
- 이벤트: `settings-changed`(Config)는 저장·삭제·공통 설정 후에 보낸다. `settings-preview` 제거. `send-progress`, `summon` 그대로.
