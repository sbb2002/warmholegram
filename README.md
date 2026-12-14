# 🌌 Wormhole File Transfer

**"나에게" 보내기 귀찮으시다구요?**

이제 웜홀에 가져다 던지세요! 파일을 드래그하면 간편하고 빠르게 파일을 보낼 수 있습니다. 이 앱은 telegram api를 활용하여 제작되었습니다.

![image](docs/pictures/running.gif)

---

## 1. Overview (기능 요약)
* **Drag & Drop 전송:** 화면 가장자리의 색인 탭으로 파일을 끌어다 놓으면 그 탭의 텔레그램 대화방으로 즉시 전송됩니다.
* **여러 대화방:** 같은 봇이 들어가 있는 개인 대화·그룹·채널을 탭으로 최대 8개까지 둘 수 있습니다.
* **Fast Start:** Rust + Tauri로 만든 7.5MB 단일 실행 파일입니다. Python 설치 없이 1초 안에 켜집니다.
* **Customizing:** 탭 이름·색(블랙홀 색조도 함께), 캐비넷 위치(왼쪽/오른쪽, 높이)를 바꿀 수 있습니다.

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
* 처음 실행하면 화면 오른쪽 끝에 `+` 탭이 보입니다. 클릭하면 탭이 펼쳐지며 편집기가 열립니다.
* 아까 메모한 **Chat ID**와 **Bot Token**을 적고 **저장**을 눌러주세요. 이름을 비워 두면 텔레그램의 대화방 이름이 들어갑니다.
* 대화방을 더 추가하려면 탭을 **우클릭 → Add new chatroom**. 탭마다 다른 봇을 쓸 수도 있습니다.
* 그룹에 보내려면 봇을 그 그룹에 초대한 뒤 그룹의 Chat ID(`-100…`)를 넣으세요.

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

탭을 **우클릭**하면 메뉴가 나옵니다: **Open this chatroom / Add new chatroom / Settings / Exit**.
* **Settings:** 탭이 옆으로 더 펼쳐지며 이름, Chat ID, Bot Token(눈 버튼으로 보이기/가리기), 손잡이 색을 바꿉니다. 색을 바꾸면 블랙홀과 탭 색도 함께 바뀝니다. 아래 줄에서 **자동 실행**과 **왼쪽/오른쪽** 위치를 정합니다.
* **휴지통(빨간 막대):** 한 번 더 물어본 뒤 그 대화방 탭을 지웁니다.
* **Exit:** 프로그램을 종료합니다. 창을 닫았다면 exe를 다시 실행하면 그 자리에 다시 나타납니다.
* 보낸 메시지는 알림 없이 조용히 도착합니다.

---

## 5. Copyrights
* 본 프로젝트는 **MIT License**를 따릅니다. 
* 누구나 자유롭게 수정 및 재배포가 가능합니다.

## 6. Credits
- `ui/assets/andromeda.jpg`

![image](ui/assets/andromeda.jpg) \
Captured by **NASA/JPL-Caltech/Univ. of Ariz. (Spitzer Space Telescope)** \
(https://images.nasa.gov/details/PIA07828)