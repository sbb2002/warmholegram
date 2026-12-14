# 🌌 Wormhole File Transfer

**"나에게" 보내기 귀찮으시다구요?**

이제 웜홀에 가져다 던지세요! 파일을 드래그하면 간편하고 빠르게 파일을 보낼 수 있습니다. 이 앱은 telegram api를 활용하여 제작되었습니다.

![image](docs/pictures/running.gif)

---

## 1. Overview (기능 요약)
* **Drag & Drop 전송:** 어떤 파일이든 웜홀 위젯으로 드래그하면 즉시 내 텔레그램으로 전송됩니다.
* **Fast Start:** Rust + Tauri로 만든 7.5MB 단일 실행 파일입니다. Python 설치 없이 1초 안에 켜집니다.
* **Customizing:** 설정창을 통해 위젯의 투명도와 기본 회전 속도를 자유롭게 조절할 수 있습니다.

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
* 처음 실행하면 설정창이 자동으로 열립니다. 이후에는 웜홀을 **우클릭**하거나 시스템 트레이에서 **설정**에 들어가세요.
* 아까 메모한 **Bot Token**, **Chat ID**를 여기 적고 **저장**을 눌러주세요.

![image](docs/pictures/setup_wormhole.png)

### 2) 파일 및 텍스트 전송
* 전송할 파일이나 이미지를 마우스로 끌어서 화면의 **보라색 테두리 웜홀 위젯** 위에 놓으세요.
* 전송 중에는 웜홀에 진행률이 표시되고, 완료·실패 결과도 웜홀 안에 표시됩니다.

![image](docs/pictures/running.gif)

### 3) 메시지 및 클립보드 확인
* **웜홀 위젯의 테두리를 더블 클릭**하세요.
* 연결된 텔레그램 챗봇 방이 즉시 열리며, 전송 내역 확인이나 텍스트 복사가 가능합니다.

![image](docs\pictures\open_browser.gif)

---

## 4. Settings (상세 설정)

### 1) 환경 설정 (Settings)
* **Bot Token / Chat ID:** 텔레그램 연동 정보를 수정합니다.
* **Opacity (투명도):** 위젯의 투명도를 조절하여 작업에 방해되지 않게 설정합니다.
* **Rotation Speed (회전속도):** 웜홀의 기본 회전 속도를 취향에 맞게 설정합니다.

### 2) 시스템 트레이 (System Tray)
* 작업표시줄 아이콘을 우클릭하여 다음 기능을 사용할 수 있습니다.
  - **웜홀 보이기/숨기기:** 위젯을 잠시 숨기거나 다시 보이기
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