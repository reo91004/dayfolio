<div align="center">

<img src="app/web/logo.svg" width="84" alt="">

# Dayfolio

**연구한 날을 달력에 남기고, 필요한 기록만 함께 봅니다.**

[![release](https://img.shields.io/github/v/release/reo91004/dayfolio?label=release&color=0b7a62)](https://github.com/reo91004/dayfolio/releases/latest)
[![ci](https://img.shields.io/github/actions/workflow/status/reo91004/dayfolio/ci.yml?branch=main&label=ci)](https://github.com/reo91004/dayfolio/actions/workflows/ci.yml)
![platforms](https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Ubuntu-native%20window-0b7a62)

[설치](#설치) · [사용 설명서](docs/guide.md) · [공동 공간 서버](docs/server.md) · [개발](docs/development.md) · [개인정보](docs/privacy.md)

</div>

<img src="docs/images/journal.webp" alt="달력에서 고른 날짜의 한 일, 질문, 할 일, 강의와 첨부를 오른쪽에 보여 주는 연구 일지 화면">

Dayfolio는 하루 단위로 쓰는 연구 일지입니다. 한 일과 질문, 할 일, 강의 진도, 논문과 결과 파일을 날짜에 붙여 두면 검색, 통계, 주간 보고서가 그 기록에서 만들어집니다. 일지는 내 컴퓨터에 저장되며 계정이나 인터넷 없이 쓸 수 있습니다. (화면은 모두 예시 데이터입니다.)

## 기능

| 기능 | 내용 |
| --- | --- |
| **연구 일지** | 치는 대로 모양이 잡히는 Markdown, 0.5초 뒤 자동 저장, 분류로 묶는 프로젝트와 프로젝트별 달력, 날마다 고르는 일지 템플릿, 모든 날짜의 남은 할 일 모아 보기, 내용과 파일명 검색(⌘K · Ctrl+K) |
| **자료 보관함** | 끌어다 놓아 첨부. 같은 파일은 여러 날에 붙여도 원본 하나만 보관 |
| **논문과 문서 읽기** | PDF에 마우스를 올려 미리 보고, 앱 안에서 일지와 나란히 읽기. Word와 한글 문서도 같은 자리에서 열림. 고른 문장은 그 쪽으로 돌아가는 링크와 함께 원하는 일지 항목에 인용. 문장에 색과 라벨을 붙이고 메모를 써 논문별로 모아 보기. 논문 옆에서 Claude Code, Codex, Gemini에 질문하고, 답변이 알려 주는 쪽으로 이동하기 |
| **강의 진도** | 링크와 멈춘 위치를 적어 두고 다음 날 이어서 기록 |
| **보고서와 통계** | 기간과 프로젝트로 주간 미팅 초안을 만들고 Markdown, PDF, Notion으로 내보내기 |
| **공동 공간** | 스터디와 프로젝트마다 같은 달력을 두고, 직접 고른 글과 파일만 공유. 글마다 댓글로 이야기하고, 그림판에서 그린 그림을 올림 |
| **내 기기끼리 동기화** | 켜면 여러 컴퓨터에서 같은 일지와 논문에 남긴 대화·번역을 이어 씀. 내 Google Drive, iCloud Drive(Mac), 공동 공간 서버 중에서 고르며 암호화한 뒤 보냄 |
| **연구 도우미** | 이 컴퓨터나 SSH 서버의 연구 폴더를 Claude Code, Codex, Gemini가 읽고 설명하며, 일지 초안을 제안 |
| **외부 연동** | Notion, Slack, Claude Code, Codex를 버튼으로 연결. Git과 SSH 서버의 기록 가져오기 |
| **백업** | 날짜별 Markdown과 원본 파일이 든 ZIP. 복원 전에 파일을 검증하고 기존 일지를 따로 보관 |

<table>
<tr>
<td width="50%"><img src="docs/images/stats.webp" alt="연간 기록과 프로젝트별 기록 일수를 보여 주는 연구 통계 화면"></td>
<td width="50%"><img src="docs/images/report.webp" alt="한 주의 일지를 프로젝트별로 묶은 보고서 초안 화면"></td>
</tr>
</table>

## 설치

| 운영체제 | 방법 |
| --- | --- |
| **macOS 13 이상** (Apple Silicon · Intel) | [Dayfolio-mac.dmg](https://github.com/reo91004/dayfolio/releases/latest/download/Dayfolio-mac.dmg)를 열고 Applications로 끌어다 놓기 |
| **Windows 10 · 11** (x64) | [Dayfolio-windows-setup.exe](https://github.com/reo91004/dayfolio/releases/latest/download/Dayfolio-windows-setup.exe) 실행. 관리자 권한이 필요 없습니다 |
| **Ubuntu 22.04 이상** (x64 · ARM64) | 아래 두 줄 실행 |

```sh
sudo apt install libwebkit2gtk-4.1-0
curl -fsSL https://raw.githubusercontent.com/reo91004/dayfolio/main/install.sh | sh
```

유료 개발자 인증서로 서명하지 않아 처음 실행할 때 macOS와 Windows가 경고를 띄웁니다. 여는 방법은 [사용 설명서](docs/guide.md)에 있습니다. 새 버전이 나오면 앱에 알림이 뜨고, ‘업데이트’를 누르면 내려받은 파일을 검증한 뒤 교체합니다.

## 공동 공간

<img src="docs/images/space.webp" alt="스터디 멤버들의 기록이 날짜별로 모인 공동 공간 달력">

연구실이나 스터디에서 컴퓨터 한 대를 서버로 켜 두면 됩니다. 멤버는 초대 코드를 붙여 넣거나, 접속 코드를 넣고 닉네임과 비밀번호로 가입을 신청합니다. VPN 설치나 별도 계정은 필요 없습니다.

- 올린 글과 파일, 골라서 공개한 날짜만 서버로 갑니다. 개인 일지는 [동기화](docs/guide.md#내-기기끼리-동기화)를 켠 경우에만, 암호화해서 서버에 보관합니다.
- 앱과 서버는 TLS 1.3으로 직접 암호화해 통신합니다. 중간의 프록시는 내용을 볼 수 없습니다.
- 서버 운영자는 공유된 글과 파일을 볼 수 있습니다. 이 파일들은 서버 디스크에서 따로 암호화하지 않습니다.

서버를 켜고 공개하는 방법, 모니터 없는 컴퓨터에서 돌리는 방법은 [공동 공간 서버](docs/server.md)에 정리했습니다.

## 외부 연동

새로 설치하면 잠겨 있고, ‘설정 → 외부 연동’에서 잠금을 풀어야 동작합니다.

| 도구 | 연결 | 하는 일 |
| --- | --- | --- |
| Notion | 버튼을 누르고 브라우저에서 허용 | 고른 페이지에 일지 데이터베이스를 두고 양쪽에서 고치기, 페이지 가져오기, 보고서 보내기 |
| Slack | 연구실에서 앱을 한 번 만든 뒤 연결 | 발표 자료를 고른 채널로 보내기 |
| Claude Code · Codex | ‘연결’ 버튼이 MCP 서버를 등록 | 작업 요약을 초안으로 받기, 허용하면 저장된 일지 읽기. 앱 안에서는 [연구 도우미](docs/guide.md#연구-폴더와-연구-도우미)로 대화 |
| Git · SSH | 연구 폴더를 여러 개 등록(이 컴퓨터 경로나 SSH 별칭) | 그날의 커밋, 서버의 파일과 초안 가져오기 |

로그인 정보는 macOS 키체인, Windows 암호화 저장소, Linux 보안 저장소에 보관합니다. 무엇이 어디로 가는지는 [개인정보처리방침](docs/privacy.md)에 정리했습니다.

## 동작 방식

창은 운영체제가 제공하는 웹 엔진(WKWebView, WebView2, WebKitGTK)으로 그립니다. 저장과 연동은 Go로 만든 엔진이 맡고, 창을 닫으면 엔진도 끝납니다. 공동 공간 서버를 켠 컴퓨터에서만 계속 실행됩니다.

```mermaid
flowchart TB
  subgraph pc["내 컴퓨터"]
    W["창 (Swift, Win32, GTK)"] <-->|"루프백 HTTP"| E["엔진 (Go)"]
    E --> D[("일지 폴더")]
  end
  E <-->|"TLS 1.3"| H["공동 공간 서버"]
  E -.->|"잠금을 풀었을 때"| X["Notion · Slack · SSH"]
  C["Claude Code · Codex"] -.->|"MCP"| E
```

변경이 있을 때만 엔진이 창에 알리므로 주기적으로 도는 작업이 거의 없습니다. Intel Mac mini에서 쟀을 때, 열어 둔 채 쓰지 않는 앱은 CPU를 1초에 약 0.3ms 썼습니다. 브라우저 창을 쓰던 이전 버전은 약 12ms였습니다.

| 폴더 | 내용 |
| --- | --- |
| [`app/`](app) | 엔진, 공동 공간 서버, 화면(`app/web/`), Windows 창 |
| [`mac/`](mac) · [`linux/`](linux) | macOS 창(Swift), Linux 창(C) |
| [`packaging/`](packaging) | 배포 파일, 설치 프로그램, 아이콘, 체험판 |
| [`tests/`](tests) | 실제 앱과 창을 띄우는 통합 테스트 |
| [`docs/`](docs) | 사용 설명서, 서버 운영, 개발 문서 |

## 직접 빌드하기

Go 1.24 이상이 필요합니다.

```sh
git clone https://github.com/reo91004/dayfolio && cd dayfolio
go test ./app
go build -o Dayfolio ./app
./Dayfolio
```

이렇게 만든 실행 파일은 Windows에서는 자기 창으로, macOS와 Linux에서는 기본 브라우저로 열립니다. 창까지 포함한 빌드, 테스트, 새 버전 배포는 [개발 문서](docs/development.md)를 보세요.

버그와 제안은 [이슈](https://github.com/reo91004/dayfolio/issues)로 남겨 주세요. 일지 내용이나 초대 코드가 화면에 보이지 않는지 먼저 확인해 주세요.

## 오픈소스

[Pretendard](https://github.com/orioncactus/pretendard), [Lucide](https://lucide.dev), [CodeMirror](https://codemirror.net), [PDF.js](https://github.com/mozilla/pdf.js), [docx-preview](https://github.com/VolodymyrBaydalka/docxjs), [KaTeX](https://katex.org), [rhwp](https://github.com/edwardkim/rhwp), [go-webview2](https://github.com/wailsapp/go-webview2), [golang.org/x/sys](https://pkg.go.dev/golang.org/x/sys)를 사용합니다. 각 라이선스는 [`app/licenses/`](app/licenses)에 있으며 앱의 ‘설정 → 일반’에서도 볼 수 있습니다.
