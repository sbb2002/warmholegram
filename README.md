# 🌌 Wormhole File Transfer

**"나에게" 보내기 귀찮으시다구요?**

이제 웜홀에 가져다 던지세요! 파일을 드래그하면 간편하고 빠르게 파일을 보낼 수 있습니다. 이 앱은 telegram api를 활용하여 제작되었습니다.

![image](docs/pictures/running.gif)

---

## 1. Overview (기능 요약)
* **Drag & Drop 전송:** 화면 가장자리의 색인 탭으로 파일을 끌어다 놓으면 그 탭의 텔레그램 대화방으로 즉시 전송됩니다.
* **여러 대화방:** 같은 봇이 들어가 있는 개인 대화·그룹·채널을 탭으로 최대 8개까지 둘 수 있습니다.
* **Fast Start:** Rust + Tauri로 만든 7.5MB 단일 실행 파일입니다. Python 설치 없이 1초 안에 켜집니다.
* **Customizing:** 탭 이름·색, 캐비넷 위치(왼쪽/오른쪽, 높이), 접힌 탭 불투명도, 블랙홀 회전 속도를 바꿀 수 있습니다.

---

## 2. Installation (설치 및 실행)

> **참고:** Windows 10/11 전용입니다 (WebView2 런타임 사용, Windows 11에는 기본 설치되어 있음).

### 1) 빌드 도구 설치
* **Rust:** https://rustup.rs 에서 설치합니다.

### 2) Telegram 봇 개설
프로그램을 사용하기 위해 전송 통로가 될 봇을 준비해야 합니다.
1. 텔레그램에서 **@BotFather**를 검색하여 대화를 시작합니다.

![image](docs/pictures/find_botfather.gif)

2. `/newbot` 명령어로 봇을 생성하고 **Bot Token**을 발급받습니다.

![image](docs/pictures/make_newbot.gif)

3. 새로 만든 봇을 시작하세요.

![image](docs/pictures/start_newbot.gif)

4. **Bot Token** 값을 아래 주소에 붙여넣어 브라우저에서 접속합니다. \
그런 후 이 챗봇에게 아무말을 걸어보고 이 브라우저를 새로고침합니다. \
그러면 새로고침했을 때 **Chat ID** 값이 나타납니다.

> `https://api.telegram.org/bot[BOT TOKEN]/getUpdates`

![image](docs/pictures/get_chat_id.png)

5. 발급받은 **Bot Token**과 **Chat ID**를 잘 메모해두세요!

### 3) 빌드 및 실행
```bash
cd src-tauri
cargo build --release
```
* 빌드가 끝나면 `src-tauri/target/release/wormhole.exe`를 실행합니다.
* 설정은 `%APPDATA%\dev.local.wormhole\config.json`에 저장됩니다.

---

## 3. How to use? (사용 방법)

### 1) Bot Token과 Chat ID 입력
* 처음 실행하면 설정창이 자동으로 열립니다. 이후에는 탭을 **우클릭**하거나 시스템 트레이에서 **설정**에 들어가세요.
* 아까 메모한 **Bot Token**을 적고, **+ 대화방 추가**로 **Chat ID**를 넣은 뒤 **저장**을 눌러주세요. 이름을 비워 두면 텔레그램의 대화방 이름이 들어갑니다.
* 그룹에 보내려면 봇을 그 그룹에 초대한 뒤 그룹의 Chat ID(`-100…`)를 추가하세요.

![image](docs/pictures/setup_wormhole.png)

### 2) 파일 및 텍스트 전송
* 전송할 파일이나 텍스트를 끌어서 화면 끝의 **탭** 위로 가져가면 블랙홀이 열립니다. 놓으면 전송됩니다.
* 탭을 한 번 클릭한 뒤 **Ctrl+V**를 누르면 클립보드의 캡처·파일·텍스트를 보냅니다.
* 진행률과 결과는 탭에 표시됩니다. 실패하면 붉은 배지가 남고, **배지를 클릭하면 다시 보냅니다.**
* 탭을 **위아래로 끌면** 캐비넷 높이를 옮길 수 있습니다.

![image](docs/pictures/running.gif)

### 3) 메시지 및 클립보드 확인
* **탭을 더블 클릭**하세요.
* 그 탭의 텔레그램 대화방이 열리며, 전송 내역 확인이나 텍스트 복사가 가능합니다.

![image](docs\pictures\open_browser.gif)

---

## 4. Settings (상세 설정)

### 1) 환경 설정 (Settings)
* **봇 토큰 / 대화방:** 텔레그램 연동 정보와 탭(이름, 색, 순서)을 수정합니다. 저장할 때 텔레그램에 연결을 확인합니다.
* **캐비넷 위치:** 화면 왼쪽 또는 오른쪽.
* **접힌 탭 불투명도 / 블랙홀 회전 속도:** 취향에 맞게 조절합니다.

### 2) 시스템 트레이 (System Tray)
* 작업표시줄 아이콘을 우클릭하여 다음 기능을 사용할 수 있습니다.
  - **웜홀 보이기/숨기기:** 캐비넷을 잠시 숨기거나 다시 보이기
  - **설정:** 설정 다이얼로그 열기
  - **종료:** 프로그램 완전히 종료

---

## 5. Copyrights
* 본 프로젝트는 **MIT License**를 따릅니다. 
* 누구나 자유롭게 수정 및 재배포가 가능합니다.

## 6. Credits
- `ui/assets/andromeda.jpg`

![image](ui/assets/andromeda.jpg) \
Captured by **NASA/JPL-Caltech/Univ. of Ariz. (Spitzer Space Telescope)** \
(https://images.nasa.gov/details/PIA07828)