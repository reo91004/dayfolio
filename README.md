# Dayfolio

Dayfolio는 Mac(Apple Silicon·Intel), Windows, Ubuntu에서 자기 창으로 실행되는 개인 연구 일지입니다. 달력에서 날짜별로 메모, 할 일, 강의 진도와 파일을 기록합니다. 같은 내용의 첨부는 여러 날에 연결해도 원본 하나만 저장합니다. 한글 글꼴, 아이콘, 화면 코드는 실행 파일에 들어 있습니다.

- [시작과 업데이트, 연동과 백업](START.txt)에서 첫 실행 방법과 기존 일지 이전 방식을 확인할 수 있습니다.
- [Mac mini 서버 운영과 초대](NETBIRD.txt)에서 모니터가 없는 서버의 터미널 명령, 권한 회수와 서버 백업을 확인할 수 있습니다.

## 설치

| 운영체제 | 방법 |
| --- | --- |
| Mac (macOS 13 이상) | [Dayfolio-mac.dmg](https://github.com/reo91004/dayfolio/releases/latest/download/Dayfolio-mac.dmg)를 열어 Applications로 끌어다 놓기 |
| Windows 10·11 (x64) | [Dayfolio-windows-setup.exe](https://github.com/reo91004/dayfolio/releases/latest/download/Dayfolio-windows-setup.exe) 실행 |
| Ubuntu 등 Linux, 또는 터미널로 설치하는 Mac | `curl -fsSL https://raw.githubusercontent.com/reo91004/dayfolio/main/install.sh \| sh` |

유료 개발자 인증서로 서명하지 않아 Mac과 Windows에서 처음 실행할 때 경고가 나옵니다. 여는 방법은 [START.txt](START.txt)의 ‘시작하기’에 있습니다. 새 버전은 앱 안의 알림에서 한 번에 설치합니다.

## 공동 공간 달력

상단의 공간 이름과 왼쪽의 내 공간 목록에서 프로젝트와 스터디를 전환합니다. 개인 연구 일지와 같은 월간 달력에서 날짜를 선택하면 오른쪽에 멤버별 기록, 질문, 다음 할 일, 파일과 강의가 표시됩니다. 작성자와 자료 필터, 목록 보기, 공간 내 검색과 활동 표도 지원합니다. 개인 일지와 각 공동 공간은 선택한 날짜와 데이터를 구분합니다.

달력의 입력 칸은 창을 닫으면 사라지는 임시 초안입니다. 공유 전 내용과 첨부를 확인하고 ‘이 공간에 공유’를 눌러 게시합니다. 개인 일지는 로컬에 자동 저장됩니다.

## 저장과 공유 범위

| 기능 | 보관 위치와 동작 |
| --- | --- |
| 달력, 첨부, 강의, 검색, 통계, 보고서 | 사용 중인 기기. 계정과 인터넷 없이 작동합니다. |
| Notion, Slack, SSH, SFTP, 원격 Git, MCP 일지 읽기 | 새 설치 시 잠김. 기존 설치는 설정을 유지합니다. ‘외부 연동’에서 한꺼번에 잠글 수 있습니다. |
| 친구, 프로젝트와 스터디 | 직접 게시한 글·파일·강의, 선택한 활동 날짜, 닉네임과 참여 정보를 운영자 서버에서 관리합니다. |
| 백업 | 개인 ZIP과 공동 공간 백업의 범위가 다릅니다. 서버 키가 들어 있는 `rooms.json`은 공유하지 마세요. |

## 공동 공간 서버와 로그인

저장소의 `server.json`에 공개 서버가 있으면 앱의 ‘공동 공간’에 로그인 화면이 나옵니다. 닉네임과 비밀번호로 가입하면 만드는 공간이 모두 그 서버에 저장됩니다. `server.json`이 없으면 초대 코드로 참여하거나 직접 서버를 켭니다. 서버를 공개하는 방법은 [NETBIRD.txt](NETBIRD.txt) 3절에 있습니다.

## 친구가 코드만으로 참여하려면

1. 운영자가 NetBird로 연결된 Mac mini에서 Dayfolio의 공동 공간 서버를 시작합니다. 서버 운영은 선택 사항입니다.
2. [NetBird Reverse Proxy](https://docs.netbird.io/manage/reverse-proxy)의 HTTPS 서비스로 Mac mini의 47832만 연결합니다. 대상 프로토콜은 HTTP이고 서비스에 로그인·인증은 걸지 않습니다. TLS를 그대로 통과시키는 프록시도 쓸 수 있습니다. 인터넷에서 연결할 수 있는 주소이므로 기관의 서비스 공개 규정을 먼저 확인하세요.
3. Mac mini의 ‘공동 공간 → 서버 연결 → 외부 초대 설정’에서 공개 도메인과 수신 포트를 검증합니다. 공간 멤버 관리에서 한 명씩 초대합니다.
4. 친구는 Dayfolio 1.2 이상에서 ‘공동 공간 → 초대 코드 입력’에 `DF2-` 코드를 붙여 넣습니다. NetBird 설치와 가입이 필요 없습니다. 24시간 유효한 일회용 코드입니다. 본인 계정 연결용 코드는 친구에게 보내지 마세요.

개인 일지 화면은 기기 내부의 임의 포트로만 제공합니다. 기존 내부 연결은 TCP 47831과 `DF1-` 코드를 사용합니다. 외부 연결은 별도 포트에서 공동 공간 API만 처리합니다. TLS 1.3으로 전송하면서 코드에 든 서버 인증서를 확인합니다. 서버 운영자가 공유된 데이터를 열람할 수 있습니다. 저장 파일 자체의 암호화는 제공하지 않습니다.

## 로컬 빌드

Go 1.24 이상이 필요합니다. 실행 시 외부 Go 모듈이나 Node.js는 필요 없습니다.

```sh
go test -buildvcs=false ./...
go vet -buildvcs=false ./...
go build -buildvcs=false -trimpath -o Dayfolio .
./Dayfolio
```

Windows의 PowerShell에서는 다음 두 줄로 빌드하고 실행합니다.

```powershell
go build -buildvcs=false -trimpath -ldflags='-H=windowsgui' -o Dayfolio.exe .
.\Dayfolio.exe
```

- `Dayfolio --no-open`은 창을 열지 않고 터미널에 이번 세션의 로컬 주소를 표시합니다. 개발할 때 브라우저로 여는 용도이며 주소를 공유하지 마세요.
- `go run .`처럼 창 프로그램 없이 실행하면 기본 브라우저로 엽니다.
- `Dayfolio version`은 버전을 표시하고 `Dayfolio update`는 새 버전을 설치합니다. Linux의 `Dayfolio desktop`은 앱 목록에 추가합니다.
- `DAYFOLIO_HOME`에 별도 데이터 폴더의 절대 경로를 지정할 수 있습니다. 테스트에는 새 폴더를 사용하세요.
- `Dayfolio mcp`는 표준 입출력으로 제안 도구를 제공합니다. 연동 잠금을 풀고 명시적으로 `--read`를 추가할 때만 일지 읽기를 제공합니다.
- `NOTION_TOKEN`을 환경 변수로 받을 수 있습니다. 기본값은 없음입니다. Notion API 버전은 2026-12-01입니다.

## 새 버전 배포

1. `update.go`의 `version`을 올리고 main에 병합합니다.
2. 같은 번호의 태그를 올립니다. 예) `git tag v1.5.0 && git push origin v1.5.0`

GitHub Actions(`.github/workflows/release.yml`)가 테스트하고 모든 설치 파일을 만들어 릴리스로 게시합니다. 설치된 앱은 최신 릴리스를 확인하고, GitHub가 기록한 SHA-256과 맞는 파일만 설치합니다. 파일 이름은 `update.go`와 `install.sh`가 사용하므로 바꾸지 마세요.

로컬에서 만들 때는 Xcode 명령어 도구가 있는 macOS에서 다음을 실행합니다. Mac 앱은 임시 서명하며 Windows 설치 프로그램은 Inno Setup이 있는 Windows에서 `windows-setup.iss`로 만듭니다.

```sh
python3 release.py dist
python3 preview.py dist/Dayfolio-Preview.html
```

앱 아이콘은 web/logo.svg에서 렌더링했습니다. rsrc_windows_amd64.syso는 go-winres 0.3.3으로 만든 아이콘과 매니페스트입니다.

## 테스트

```sh
python3 -m pip install playwright
python3 -m playwright install chromium
DAYFOLIO_BIN="$PWD/Dayfolio" CHECK_GIT=1 python3 tests/workflow.py
DAYFOLIO_BIN="$PWD/Dayfolio" python3 tests/teams.py
DAYFOLIO_BIN="$PWD/Dayfolio" python3 tests/headless.py
python3 tests/update.py
python3 tests/login.py
python3 tests/mac.py /Applications/Dayfolio.app
```

`update.py`는 로컬 릴리스 서버로 실행 중인 앱과 서버를 실제로 교체해 봅니다. Python 3.10 이상이 필요합니다. 통합 테스트는 별도 임시 폴더에 기록을 만든 후 삭제합니다. Chromium 실행 파일 경로는 CHROMIUM으로 지정할 수 있습니다. CHECK_SSH는 로컬 테스트용 별칭 testlab이 임시 폴더를 공유하는 경우에만 사용하세요. 실제 서버에 사용할 옵션이 아닙니다. Go 단위 테스트에서 Notion과 Slack 요청은 모의 응답으로 검증합니다. 협업 테스트는 127.0.0.1의 TCP 47831, 47832를 사용합니다. relay_test.go는 로컬 TCP 중계기로 외부 초대 경로를 검증합니다. 실제 NetBird 도메인은 필요하지 않습니다. 여러 협업 테스트를 동시에 실행하면 포트가 충돌할 수 있습니다.

## 주요 파일

- main.go에서 실행, 단일 인스턴스, 루프백 HTTP 화면, 저장 요청의 버전 확인을 처리합니다.
- window.go는 창과 엔진의 약속(`--shell`), 변경 알림, 파일 열기와 저장을 맡습니다. mac/Dayfolio.swift는 macOS 창입니다.
- data.go는 일지와 파일을 관리하고 backup.go는 ZIP 생성, 검증, 복원을 처리합니다.
- materials.go는 내용별 원본과 구버전 변환, slack.go는 발표 파일 전송을 처리합니다.
- host.go는 초대 코드, 인증서와 데스크톱 연결을 관리합니다. hub.go는 개인 일지에 접근하지 않는 별도 공유 API입니다.
- password.go는 비밀번호 저장과 시도 횟수 제한을 맡습니다. uitest.go는 tests/login.py만 쓰며 배포본에 들어가지 않습니다.
- relay.go와 relay_cli.go는 외부 초대와 서버 관리를 처리합니다. privacy.go는 개인 일지 연동 잠금을 관리합니다.
- web/extra.js는 보관함 연결, 기초 공부와 전송 설정을 담당합니다. web/spaces.js는 공동 공간 화면을 제공합니다.
- update.go는 새 버전 확인과 교체, desktop_linux.go는 Linux 앱 목록 등록을 맡습니다.
- connections.go는 Notion, Git과 OpenSSH 연동을 처리합니다.
- mcp.go는 로컬 MCP 서버입니다. dayfolio_remote.py는 Linux용 제안 전용 MCP 서버입니다.
- web/app.js에는 달력과 편집기, web/views.js에는 보관함, 통계 및 보고서, web/connect.js에는 연동과 백업 화면이 있습니다.
- preview.js와 preview.py는 실제로 데이터를 저장하지 않는 별도 체험판에만 쓰입니다.
- Pretendard Variable과 Lucide의 라이선스는 licenses 폴더에 포함됩니다.
