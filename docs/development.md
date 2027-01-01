# 개발 안내

Dayfolio의 구조, 빌드, 테스트, 배포 방법입니다. 앱을 쓰는 방법은 [사용 안내](guide.md)에, 서버 운영은 [서버 안내](server.md)에 있습니다.

## 구조

운영체제마다 작은 창 프로그램이 있고, 실제 작업은 Go로 만든 엔진이 합니다. 한글 글꼴, 아이콘, 화면 코드는 엔진 실행 파일에 들어 있습니다.

```mermaid
flowchart LR
  subgraph pc["사용자 컴퓨터"]
    win["창 프로그램"]
    engine["엔진"]
    files[("데이터 폴더")]
    win -->|"루프백 HTTP"| engine
    engine --> files
  end
  subgraph srv["서버 컴퓨터"]
    relay["relay, TCP 47832"]
    inner["내부망 연결, TCP 47831"]
    hub["공동 공간 API"]
    store[("hub 폴더")]
    relay --> hub
    inner --> hub
    hub --> store
  end
  engine -->|"공개 프록시, TLS 1.3"| relay
  engine -->|"NetBird, TLS 1.3"| inner
```

| 부분 | 하는 일 |
| --- | --- |
| 창 프로그램 | 엔진을 `--shell`로 실행하고, 엔진이 첫 줄에 출력한 주소를 엽니다. macOS는 WKWebView, Windows는 WebView2, Ubuntu는 WebKitGTK 4.1을 씁니다. |
| 엔진 | `127.0.0.1`의 임의 포트에서 화면과 API를 제공하고 일지를 저장합니다. 창이 닫혀 표준 입력이 끝나면 종료합니다. 서버를 켜 둔 컴퓨터에서는 계속 실행됩니다. |
| hub | 공동 공간의 글, 파일, 계정을 관리합니다. 멤버가 동기화하는 개인 일지는 암호화된 상태로만 보관합니다. |
| relay | 외부 연결을 별도 포트에서 받아 공동 공간 API로만 넘깁니다. 앱은 코드에 든 서버 인증서를 확인합니다. |

Ubuntu의 창은 NVIDIA 그래픽에서 모든 것을 CPU로 그립니다. 그래서 다시 그리는 넓이가 곧 입력 지연입니다. 화면 전체를 담는 요소에 `display: grid`를 쓰면 글자 하나에 항목 전체를 다시 그리고, 논문 쪽에 흐린 그림자를 두면 스크롤할 때마다 새로 계산합니다. 둘 다 피하세요.

업데이트로 앱이 교체되면 엔진이 종료 코드 75로 끝나고, 창 프로그램이 새 버전을 다시 실행합니다. macOS에서는 지금 창 프로그램이 완전히 끝난 다음에 엽니다. 둘이 함께 떠 있으면 Dock이 다른 앱으로 보고 아이콘을 하나 더 만듭니다.

| TCP 포트 | 쓰임 |
| --- | --- |
| 임의 포트 (루프백) | 개인 일지 화면 |
| 47831 | 내부망의 공동 공간 연결 |
| 47832 | 외부의 공동 공간 연결 |
| 47833 (루프백) | Slack 로그인 후 브라우저가 돌아오는 주소 |

## 폴더

| 위치 | 내용 |
| --- | --- |
| [app/](../app) | Go 엔진. 화면은 [app/web/](../app/web), 라이선스는 [app/licenses/](../app/licenses)에 있습니다. |
| [mac/](../mac), [linux/](../linux) | macOS와 Linux의 창 프로그램. Windows 창은 엔진 실행 파일에 들어 있습니다. |
| [packaging/](../packaging) | 배포 파일 제작, Windows 설치 프로그램, 앱 아이콘, 원격 서버용 스크립트, 체험판, 글 편집기의 소스 |
| [tests/](../tests) | 앱을 실제로 실행하는 통합 테스트 |
| `docs/` | 문서 |
| [install.sh](../install.sh) | macOS와 Linux 설치 스크립트 |

## 빌드

Go 1.24 이상이 필요합니다. Node.js는 [글 편집기](#글-편집기)를 고칠 때만 필요합니다.

```sh
go test ./app
go vet ./app
go build -trimpath -o Dayfolio ./app
./Dayfolio
```

Windows의 PowerShell에서는 다음 두 줄로 빌드하고 실행합니다.

```powershell
go build -trimpath -ldflags='-H=windowsgui' -o Dayfolio.exe ./app
.\Dayfolio.exe
```

macOS와 Linux에서는 이렇게 만든 실행 파일이나 `go run ./app`에 창 프로그램이 없어 기본 브라우저로 엽니다. 창까지 확인하려면 [배포 파일](#배포-파일-만들기)을 만드세요.

### 글 편집기

[editor.js](../app/web/editor.js)는 [packaging/editor/editor.js](../packaging/editor/editor.js)와 CodeMirror 6을 esbuild로 묶은 파일이며 저장소에 함께 둡니다. 소스를 고쳤으면 다시 묶어 같이 커밋하세요.

```sh
cd packaging/editor && npm ci --ignore-scripts && npm run build
```

`<md-text>` 요소 하나와 함수 두 개를 만듭니다. `md(글)`은 Markdown을 HTML로, `plainText(글)`은 앞부분을 기호 없이 돌려줍니다. `outline` 속성이 있으면 목차표의 글 상자가 되며, 단계와 번호는 [outline.js](../packaging/editor/outline.js)가 맡습니다. 한글을 치는 동안에는 주변의 모양을 바꾸지 않습니다. macOS는 조합 이벤트 없이 기억한 위치의 글자를 바꿔 넣으므로, 그 사이 기호가 숨으면 다른 글자를 지웁니다. WebKitGTK에서는 조합을 끝낸 바로 뒤의 Enter를 CodeMirror가 버리므로 그 표시를 지웁니다.

[links.js](../app/web/links.js)는 일지와 목차표의 `[[이름]]` 입력을 처리합니다. 목록에서 선택한 대상은 `[[project:ID|이름]]` 또는 `[[paper:문서ID|파일명]]`으로 저장합니다. 백링크는 Markdown 파서가 찾은 링크를 현재 일지와 편집 중인 글에서 읽습니다. 코드 안의 예시는 제외합니다.

[outline-file.js](../app/web/outline-file.js)는 목차표 한 편을 Markdown 사본으로 내보내거나 새 문서로 가져옵니다. `dayfolio:outline v1` 주석으로 시작하고 `dayfolio:body N` 주석 다음 N개 줄에서 본문 기호만 뺍니다. 내보내기는 앱의 자동 저장과 별개입니다. 데스크톱에서는 `outline-export`가 폴더 선택기를 열고 `saveCopy`로 새 파일을 만듭니다.

목차표의 본문은 공백 아홉 칸으로 시작하는 줄입니다. 이어진 본문 줄은 따로 떼어 Markdown으로 읽으므로, 닫지 않은 코드가 있어도 아래 단계에 영향을 주지 않습니다. 본문 안에서는 일지의 키를 그 글에 적용한 다음 결과를 목차표에 옮깁니다(`inBody`). 다른 앱으로 복사하거나 백업의 Markdown을 만들 때는 위 줄의 글자가 시작하는 칸에 맞춥니다(`outlineMarkdown`).

수식은 [math.js](../packaging/editor/math.js)가 찾고 [KaTeX](https://katex.org)가 그립니다. [app/web/katex](../app/web/katex)는 [packaging/math](../packaging/math)에서 묶은 것이며, 라이선스 파일 [katex.txt](../app/licenses/katex.txt)도 같은 명령이 만듭니다. 첫 수식이 나올 때 불러옵니다.

```sh
cd packaging/math && npm ci --ignore-scripts && npm run build
```

### PDF 보기

[app/web/pdfjs](../app/web/pdfjs)는 Mozilla [PDF.js](https://github.com/mozilla/pdf.js)의 legacy 빌드를 [packaging/pdf](../packaging/pdf)에서 묶은 것이며 저장소에 함께 둡니다. 라이선스 파일 [pdfjs.txt](../app/licenses/pdfjs.txt)도 같은 명령이 만듭니다.

```sh
cd packaging/pdf && npm ci --ignore-scripts && npm run build
```

버전을 올릴 때는 두 가지를 확인하세요. PDF.js 6은 Safari 18 이상만 지원해 macOS 13의 창에서 돌지 않을 수 있어 5.x를 씁니다. 5.6.83부터 6.2.108 미만에는 [GHSA-hq66-cqwq-w95j](https://github.com/advisories/GHSA-hq66-cqwq-w95j)가 있어 5.5.207에 둡니다.

[pdf.js](../app/web/pdf.js)가 미리보기 카드와 읽기 화면을 그리며, PDF를 처음 볼 때 `pdfjs`를 불러옵니다. 창을 닫으면 그 문서의 워커도 끝납니다. WebAssembly는 `pdfjs/worker.js`와 `documents/hwp.js`의 CSP만 허용합니다.

[notes.js](../app/web/notes.js)의 주석은 쓴 날의 `parts`에 들어가므로 저장, 합치기, 동기화, 백업이 다른 항목과 같습니다.

- `id`는 `note-<파일 SHA-256의 앞 12자리>-<임의의 12자리>`, `title`은 라벨, `text`는 `> 문장`, `> [이름.pdf 3쪽](#pdf-<SHA>-3)`, 빈 줄, 메모입니다. 논문 전체에 대한 답변에는 `> 문장`이 없고 링크만 있습니다. 어느 파일의 주석인지는 `id`로 정합니다. 표시의 종류는 `id` 끝에 `-box2`(상자와 색 번호), `-line`(취소선), `-answer`(문장 옆에 남긴 답변)로 붙이며, 없으면 형광펜입니다. 상자와 답변의 메모는 오른쪽, 취소선의 메모는 왼쪽 여백에 섭니다.
- 한 쪽에 같은 문장이 여러 번 나오면 링크 끝에 `-2`처럼 몇 번째인지 붙입니다. 좌표는 저장하지 않고 쪽의 글자에서 다시 찾습니다.
- 목차표도 `parts`에 있습니다. `id`는 `outline-<프로젝트>`이고 프로젝트가 없으면 `outline-all`입니다. 같은 프로젝트의 다른 목차표는 끝에 `_<임의의 12자리>`가 붙습니다. `title`은 이름, `text`는 Markdown이며 줄 끝에 `[p.3](#pdf-<SHA>-3)`이 붙고 `---` 한 줄이 다음 단(한 단이면 다음 쪽)을 시작합니다. 한 목차표는 `<md-text>` 하나로 편집합니다. [sheets.js](../packaging/editor/sheets.js)는 앱 안의 목차표와 별도 창에서 문단 높이를 재서 단과 쪽에 배치합니다. 자동으로 넘어간 위치는 저장하지 않습니다. `1. `은 앞 번호에서 이어지고 `5) `은 5부터 시작합니다. [format.js](../packaging/editor/format.js)는 선택한 글의 서식을 바꾸며 글자색은 `<font color="#c2311f">글</font>`로 저장합니다. 모양은 바꾼 값만 JSON으로 적고, 논문의 번역처럼 `assistant/papers/000000000000/`에 두어 같은 길로 다른 컴퓨터에 보냅니다(`papersync.go`의 `looks`). 창(`outline.html`)에는 코드가 거의 없고, 창을 연 화면이 그리고 저장합니다. 화면을 다시 불러오면 창도 닫힙니다.
- 주석과 목차표는 항목이 아니므로 `sections.go`의 `layout()`과 `app.js`의 `dayLayout()`이 뺍니다. 항목을 읽는 새 코드는 두 함수를 거치세요. 이것들까지 필요하면 `Entry.notes()`, `Entry.outlines()`와 `notesIn()`, `outlinesIn()`을 씁니다.
- 가린 부분은 `id`가 `cut-`으로 시작하고 나머지 형식은 같습니다. `title`은 ‘가림’ 또는 ‘내 말’이고, 메모 자리에 있는 글이 원문 대신 보입니다. `own-`도 같은 정규식이 항목에서 빼지만 쓰지 않습니다.
- 단축키는 [app.js](../app/web/app.js)의 `shortcutGroups` 한 표에 있습니다. 키는 `mod alt shift K` 꼴로 적고(`e.code` 기준), 바꾼 것만 설정의 `keys`에 동작별로 저장합니다(빈 문자열은 키 없음). 저장할 때는 바뀐 목록 전체를 보냅니다. ⌘·Ctrl 없는 키와 논문에서만 듣는 키, 양쪽 사이드바 키는 페이지가 처리합니다. 편집기에서 쓰는 ⌘B와 충돌하지 않도록 사이드바 메뉴에 이 키를 직접 등록하지 않습니다. macOS 메뉴에 있는 동작은 `tellMenu`가 창에 알려 `keyEquivalent`를 바꾸고, 새 키를 받는 동안에는 모두 비웁니다.
- [cuts.js](../app/web/cuts.js)는 가린 자리를 화면에 그리고, 같은 그림으로 PDF 사본을 만듭니다. 사본은 PDF.js 편집기가 `annotationStorage`에 두는 형식(형광펜 9, 그림 13, 상자와 취소선 15)을 직접 채워 `saveDocument()`로 저장합니다. 여백 메모가 있는 쪽은 저장된 파일 끝에 새로 쓰인 쪽 객체의 `MediaBox`를 같은 바이트 수 안에서 고쳐 넓히고, 다시 열어 너비를 확인합니다. 넓어지지 않은 쪽은 원래 너비로 다시 만듭니다. 공개된 API가 아니므로 PDF.js 버전을 올리면 `tests/pdf.py`의 사본 확인을 꼭 돌리세요. macOS 미리보기는 그림의 비율을 지키고 형광펜의 불투명도를 무시하므로, 그림을 자리와 같은 크기로 만들고 색을 엷게 넣습니다.

### Word와 한글 문서 보기

[app/web/documents](../app/web/documents)는 [docx-preview](https://github.com/VolodymyrBaydalka/docxjs)와 [rhwp](https://github.com/edwardkim/rhwp)를 [packaging/documents](../packaging/documents)에서 묶은 것이며 저장소에 함께 둡니다. 라이선스 파일 [documents.txt](../app/licenses/documents.txt)도 같은 명령이 만듭니다.

```sh
cd packaging/documents && npm ci --ignore-scripts && npm run build
```

rhwp는 0.8.7에 둡니다. 0.9.0부터 PDF 가져오기가 들어가 WebAssembly가 11.8 MB에서 30.3 MB로 커졌고, 2026-12-30까지 공개된 보안 문제는 0.8.7에 모두 고쳐져 있습니다. 버전을 올릴 때는 [보안 권고](https://github.com/edwardkim/rhwp/security/advisories)를 먼저 확인하고, npm 패키지에 없는 [rhwp-third-party.md](../packaging/documents/rhwp-third-party.md)도 같은 버전의 것으로 바꾸세요.

[documents.js](../app/web/documents.js)가 [pdf.js](../app/web/pdf.js)의 읽기 화면에 문서의 쪽을 그립니다. 받은 문서는 믿지 않습니다.

- 한글 문서는 워커가 읽고, 쪽마다 SVG 그림을 만듭니다. `<img>`로 보여 주므로 그 안의 스크립트와 외부 주소는 동작하지 않습니다. 그림 위에 투명한 글자를 겹쳐 고르고 복사합니다. 한 번에 60초를 넘기면 워커를 끝냅니다.
- Word 문서는 화면과 같은 스레드에서 그립니다. docx-preview가 만든 요소 가운데 정해 둔 태그와 속성만 남긴 뒤 화면에 넣습니다. 큰 문서가 창을 멈추지 않도록, 먼저 압축을 풀며 크기를 재고 한도(`docxMost`)를 넘으면 열지 않습니다.

### 명령

| 명령 | 하는 일 |
| --- | --- |
| `Dayfolio` | 앱을 엽니다. |
| `Dayfolio --no-open` | 창을 열지 않고 이번 세션의 로컬 주소를 터미널에 표시합니다. 개발할 때 브라우저로 여는 용도이며, 주소를 공유하지 마세요. |
| `Dayfolio version` | 버전을 표시합니다. |
| `Dayfolio update` | 새 버전을 설치합니다. |
| `Dayfolio desktop` | Linux의 앱 목록에 추가합니다. |
| `Dayfolio mcp` | 표준 입출력으로 초안 제안 도구를 제공합니다. 일지 읽기는 연동 잠금을 풀고 `--read`를 추가할 때만 제공합니다. `--folder ID --tool 이름`은 연구 도우미가 쓰며, 그 연구 폴더의 읽기 전용 도구를 더합니다. `--paper`는 논문에 질문할 때 쓰며, 그 논문의 글자를 읽고 찾는 도구만 제공합니다. |
| `Dayfolio hub`, `pair`, `relay` | [모니터 없는 서버](server.md#모니터-없는-서버)를 실행하고 관리합니다. |

### 환경 변수

| 이름 | 쓰임 |
| --- | --- |
| `DAYFOLIO_HOME` | 별도 데이터 폴더의 절대 경로. 테스트에는 새 폴더를 사용하세요. |
| `NOTION_TOKEN` | Notion 토큰. 기본값은 없습니다. |
| `DAYFOLIO_SLACK_TOKEN` | Slack 토큰. 저장된 연결이 없을 때 사용합니다. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `packaging/release.py`가 빌드에 넣는 Google OAuth 클라이언트. 앱 실행에는 쓰지 않습니다. |

토큰으로 연결할 때 쓰는 Notion API 버전은 2026-12-01입니다.

## 테스트

단위 테스트는 `go test ./app`으로 실행합니다. Notion, Slack, Google Drive 요청은 모의 응답으로 검증합니다. [relay_test.go](../app/relay_test.go)는 로컬 TCP 중계기로 외부 초대 경로를 검증합니다. 실제 NetBird 도메인은 필요하지 않습니다.

통합 테스트에는 Python 3.10 이상과 Playwright가 필요합니다. 먼저 `Dayfolio`를 빌드하세요.

```sh
python3 -m pip install playwright
python3 -m playwright install chromium
DAYFOLIO_BIN="$PWD/Dayfolio" CHECK_GIT=1 python3 tests/workflow.py
DAYFOLIO_BIN="$PWD/Dayfolio" python3 tests/editor.py
DAYFOLIO_BIN="$PWD/Dayfolio" python3 tests/outline.py
DAYFOLIO_BIN="$PWD/Dayfolio" python3 tests/formulas.py
DAYFOLIO_BIN="$PWD/Dayfolio" python3 tests/pdf.py
DAYFOLIO_BIN="$PWD/Dayfolio" python3 tests/documents.py
DAYFOLIO_BIN="$PWD/Dayfolio" python3 tests/teams.py
DAYFOLIO_BIN="$PWD/Dayfolio" python3 tests/headless.py
python3 tests/update.py
python3 tests/login.py

# 별도로 만든 앱으로 macOS 창을 확인합니다.
mkdir -p dist/test
PYTHONPATH=packaging python3 -c "import release, pathlib; release.bundle(pathlib.Path('dist/test').resolve())"
python3 tests/mac.py dist/test/Dayfolio.app
```

| 파일 | 확인하는 것 |
| --- | --- |
| [workflow.py](../tests/workflow.py) | 일지, 첨부, 보고서, 백업 등 개인 일지의 흐름 |
| [editor.py](../tests/editor.py) | Markdown 글 상자, 보고서로 옮긴 글, 화면 크기 버튼 |
| [outline.py](../tests/outline.py) | 목차표의 글 상자, 창, 논문 옆 패널. WebKit은 아래와 같이 확인합니다. |
| [formulas.py](../tests/formulas.py) | 수식의 입력, 읽기, 복사, 인쇄. WebKit은 아래와 같이 확인합니다. |
| [pdf.py](../tests/pdf.py) | PDF 미리보기, 읽기 화면, 인용, 주석, 질문. `BROWSER_ENGINE=webkit`이면 WebKit으로 확인합니다. |
| [documents.py](../tests/documents.py) | Word와 한글 문서의 읽기 화면, 인용, 악성 문서와 손상된 문서. WebKit은 위와 같이 확인합니다. |
| [teams.py](../tests/teams.py) | 두 사용자와 서버 하나로 공동 공간 사용 |
| [headless.py](../tests/headless.py) | 화면 없는 서버의 실행, 관리자 기기 연결, 재시작. `HUB_IP`에 이 컴퓨터의 NetBird 주소를 넣으면 실제 망을 시험합니다. |
| [update.py](../tests/update.py) | 로컬 릴리스 서버로 실행 중인 앱과 서버를 실제로 교체 |
| [login.py](../tests/login.py) | 공개 서버에서 가입, 로그인, 일지와 논문의 대화 동기화, 비밀번호 복구 |
| [mac.py](../tests/mac.py) | 빌드한 macOS 앱의 창 |
| [windows.py](../tests/windows.py) | Windows 창. Pillow도 필요합니다. |
| [linux.py](../tests/linux.py) | Linux 창. 실행 방법과 필요한 도구는 파일 첫머리에 있습니다. |

- 통합 테스트는 별도 임시 폴더에 기록을 만든 뒤 삭제합니다.
- Chromium 실행 파일 경로는 `CHROMIUM`으로 지정할 수 있습니다. `SHOTS`에 폴더를 지정하면 화면을 저장합니다.
- `CHECK_SSH`는 로컬 테스트용 별칭 `testlab`이 임시 폴더를 공유하는 경우에만 사용하세요. 실제 서버에는 사용하지 마세요.
- 협업 테스트는 `127.0.0.1`의 TCP 47831과 47832를 사용합니다. 여러 개를 동시에 실행하면 포트가 충돌할 수 있습니다.

[ci.yml](../.github/workflows/ci.yml)은 `main`에 올리거나 풀 리퀘스트를 열 때 Ubuntu, Windows, macOS에서 테스트를 실행합니다.

## 새 버전 배포

1. [update.go](../app/update.go)의 `version`을 올리고 `main`에 병합합니다.
2. 같은 번호의 태그를 올립니다.

   ```sh
   git tag v1.24.0 && git push origin v1.24.0
   ```

[release.yml](../.github/workflows/release.yml)이 태그와 `version`이 같은지 확인하고, 테스트한 뒤 모든 설치 파일을 만들어 릴리스로 게시합니다. 설치된 앱은 최신 릴리스를 확인하고, GitHub가 기록한 SHA-256과 맞는 파일만 설치합니다.

### 릴리스 파일

| 파일 | 쓰는 곳 |
| --- | --- |
| `Dayfolio-mac.dmg` | Mac에 직접 설치 |
| `Dayfolio-mac.zip` | Mac의 앱 안 업데이트와 `install.sh` |
| `Dayfolio-windows-setup.exe` | Windows에 직접 설치 |
| `Dayfolio-windows.exe` | Windows의 앱 안 업데이트, 설치하지 않고 실행 |
| `Dayfolio-linux-amd64`, `Dayfolio-linux-arm64` | Linux의 앱 안 업데이트와 `install.sh` |
| `dayfolio_remote.py` | 원격 Linux 서버에서 초안 보내기 |

`update.go`와 `install.sh`가 이 이름으로 내려받으므로 파일 이름을 바꾸지 마세요.

### 배포 파일 만들기

로컬에서 만들 때는 Xcode 명령어 도구가 있는 macOS에서 실행합니다.

```sh
python3 packaging/release.py dist
python3 packaging/preview.py dist/Dayfolio-Preview.html
```

- Mac 앱은 임시 서명합니다.
- Linux 창 프로그램은 Linux에서 [build.sh](../linux/build.sh)로 컴파일해 `app/`에 둡니다. 릴리스에서는 GitHub Actions가 만듭니다. 창 없이 만들려면 `--no-linux-window`를 붙이세요.
- Windows 설치 프로그램은 Inno Setup이 있는 Windows에서 [windows-setup.iss](../packaging/windows-setup.iss)로 만듭니다. WebView2 런타임이 없는 컴퓨터에는 설치 중에 추가합니다.
- `preview.py`는 데이터를 저장하지 않는 HTML 체험판을 만듭니다. 체험판에서는 실제 초대 코드 발급과 가입을 지원하지 않습니다.

앱 아이콘은 [logo.svg](../app/web/logo.svg)에서 렌더링했습니다. `rsrc_windows_amd64.syso`는 go-winres 0.3.3으로 만든 아이콘과 매니페스트입니다.

## 주요 파일

### 엔진

| 파일 | 맡은 일 |
| --- | --- |
| [main.go](../app/main.go) | 실행, 단일 인스턴스, 루프백 HTTP 화면, 저장 요청의 버전 확인 |
| [window.go](../app/window.go) | 창과 엔진의 약속(`--shell`), 변경 알림, 파일 열기와 저장 |
| [data.go](../app/data.go) | 일지와 파일 관리 |
| [materials.go](../app/materials.go) | 내용별 원본과 구버전 변환 |
| [backup.go](../app/backup.go) | ZIP 생성, 검증, 복원 |
| [connections.go](../app/connections.go) | Git과 OpenSSH 연동, Notion 토큰 연결, Claude Code와 Codex 등록 |
| [notion.go](../app/notion.go), [oauth.go](../app/oauth.go) | Notion 계정 연결, 브라우저 로그인 |
| [notionsync.go](../app/notionsync.go), [notionmd.go](../app/notionmd.go) | 일지와 Notion 데이터베이스를 양쪽으로 동기화하기, 일반 글과 Notion Markdown 변환 |
| [slack.go](../app/slack.go), [slack-app.json](../app/slack-app.json) | 발표 파일 전송, Slack 앱 설정 |
| [privacy.go](../app/privacy.go) | 개인 일지 연동 잠금 |
| [relocate.go](../app/relocate.go) | 일지 폴더 옮기기와 지금 폴더 찾기 |
| [mcp.go](../app/mcp.go) | 로컬 MCP 서버 |
| [folder.go](../app/folder.go) | 연구 폴더, 그 안의 목록·읽기·검색·Git 기록(로컬과 SSH) |
| [assistant.go](../app/assistant.go), [codex.go](../app/codex.go), [gemini.go](../app/gemini.go) | 연구 도우미의 Claude Code·Codex·Gemini(`agy`) 실행과 대화 |
| [papers.go](../app/papers.go) | 논문에 대한 대화, 대화에 알려 줄 주석, 논문의 글자를 읽고 찾는 도구 |
| [update.go](../app/update.go) | 새 버전 확인과 교체 |
| [desktop_linux.go](../app/desktop_linux.go) | Linux 앱 목록 등록 |

### 연구 도우미

메시지마다 사용자의 `claude`, `codex`, `agy` 가운데 하나를 한 번 실행하고, 다음 메시지는 그 도구의 세션을 이어 씁니다. 메시지는 표준 입력으로만 넘깁니다. 도구의 내장 기능은 끄고(`--tools ""`, `--disable`에 해당하는 Codex 설정), `Dayfolio mcp --folder`만 MCP 서버로 줍니다. 명령줄에는 폴더의 ID만 있고 경로와 서버 이름은 설정에서 읽습니다. 폴더 도구는 정해진 명령만 실행하며, 모든 링크를 따라간 실제 경로가 폴더 안일 때만 엽니다. SSH에서는 서버에 설치하는 것 없이 `sh` 스크립트로 같은 확인을 하고, OpenSSH의 ControlMaster로 연결 하나를 나눠 씁니다. 새 도구를 더할 때는 쓰기, 임의 명령, 네트워크 접근이 없어야 합니다.

논문에 대한 대화도 같은 `ask`가 실행합니다. 대화의 열쇠는 연구 폴더의 ID이거나 `papers/<파일 SHA-256의 앞 12자리>/chat-<ID>`이고, 임시 질문은 `temp-<ID>`로 두었다가 마지막 메시지에서 7일이 지나면 지웁니다. 파일은 `assistant/<열쇠>.json`입니다. 논문의 글자는 첫 질문 때 화면이 pdf.js로 뽑아 `text.json`에 쪽별로 저장하며, 원본을 지울 때 함께 지웁니다. `told`에는 세션에 이미 알려 준 주석의 글이 있어, 다음 메시지에는 새로 쓰거나 고친 주석만 보냅니다. 도구는 MCP의 `read_chats`로 같은 논문의 다른 대화를 읽습니다. 쪽 번역은 도구 없이 한 번 실행하고 결과를 `translation-ko.json`에 쪽별로 저장합니다. 쪽에 비해 너무 짧은 답은 거절로 보고 저장하지 않습니다. 토큰을 아끼려고 Claude Code에는 짧은 시스템 프롬프트를 주지만, Codex는 기본 지시문을 바꾸면 보안 논문을 더 자주 거절해 그대로 둡니다. 보내는 내용이 늘면 동의 파일(`paperConsent`)의 이름을 바꿔 다시 묻습니다. 받는 곳만 늘 때는 `agreed`처럼 그곳이 저절로 쓰일 때만 다시 묻습니다.

`agy`에는 내장 기능을 끄는 옵션이 없습니다. 그래서 실행할 때마다 사용자 캐시 폴더의 `Dayfolio`에 설정 폴더를 만들어 주었다가 끝나면 지우고(`--gemini_dir`), 로그인과 대화는 `agy`의 폴더를 그대로 가리킵니다(`--app_data_dir`, 상대 경로만 받습니다). 두 옵션은 `agy --help`에 없습니다. 막는 방법은 세 겹입니다. `tools: []`인 에이전트에는 모델이 부를 내장 기능이 없고, `settings.json`의 `deny`가 파일, 명령, 주소를 거부하고, 스트림에 허락하지 않은 기능이 보이면 `geminiLine`이 프로그램을 끝냅니다. `deny`에는 웹 검색을 막는 규칙이 없습니다. 첫째가 막고, 그래도 시작되면 셋째가 멈추지만 이미 보낸 검색어는 되돌리지 못합니다. `agy`를 새 버전으로 확인할 때는 에이전트의 `tools`에 `write_file`, `run_command`, `read_file`을 넣어도 모두 거부되는지 실제로 돌려 보세요(1.6.7에서 확인).

### 공동 공간

| 파일 | 맡은 일 |
| --- | --- |
| [host.go](../app/host.go) | 초대 코드, 인증서, 데스크톱 연결 |
| [hub.go](../app/hub.go) | 개인 일지와 분리된 공유 API |
| [relay.go](../app/relay.go), [relay_cli.go](../app/relay_cli.go) | 외부 초대와 서버 관리 |
| [password.go](../app/password.go) | 로그인 확인과 시도 횟수 제한 |
| [uitest.go](../app/uitest.go) | `tests/login.py`만 사용합니다. 배포본에는 들어가지 않습니다. |

### 내 기기끼리 동기화

| 파일 | 맡은 일 |
| --- | --- |
| [sync.go](../app/sync.go) | 기기 쪽. 바뀐 날짜를 올리고 받아 합치며, 첨부를 뒤이어 옮깁니다. |
| [drive.go](../app/drive.go) | 서버 대신 Google Drive에 보관하기 |
| [icloud.go](../app/icloud.go) | 서버 대신 iCloud Drive의 폴더에 보관하기 |
| [papersync.go](../app/papersync.go) | 논문에 대한 대화와 번역을 일지와 따로 옮기고 합치기 |
| [merge.go](../app/merge.go) | 두 곳에서 고친 날짜를 마지막으로 동기화한 내용과 비교해 합치기 |
| [seal.go](../app/seal.go) | 일지와 첨부의 암호화, 비밀번호로 잠근 열쇠 |
| [vault.go](../app/vault.go) | 서버 쪽. 암호문을 순서대로 보관하고, 뒤늦은 변경을 거절합니다. |

기기는 하루를 하나의 항목으로 올리면서 자기가 마지막으로 본 변경 번호를 함께 보냅니다. 그 사이 다른 기기가 바꿨으면 서버가 거절하고, 기기는 새 내용을 받아 합친 뒤 다시 보냅니다. 바뀐 것이 없으면 아무 요청도 보내지 않습니다.

Google Drive에서는 앱 전용 숨김 폴더(`appDataFolder`)에 변경 파일을 사슬처럼 이어 둡니다. `root` 파일에는 일지 열쇠와 첫 변경 파일의 ID가 있습니다. 각 변경 파일은 앞 파일이 알려 준 ID로 만들고, Drive는 이미 있는 ID를 거절하므로 두 기기가 서로 덮어쓸 수 없습니다. 변경이 200개쯤 쌓이면 일지 전체를 담은 변경 하나를 쓰고, 그 앞의 전체 변경보다 오래된 파일을 지웁니다. 지워진 변경이 필요한 기기는 가장 새로운 전체 변경부터 이어 읽습니다.

iCloud Drive에는 늦게 온 쓰기를 거절하는 기능이 없고, 두 Mac이 한 파일을 쓰면 사본이 생깁니다. 그래서 컴퓨터마다 자기 폴더에만 날짜별 파일을 쓰고 모두의 파일을 읽어 합칩니다. 각 버전에는 컴퓨터별 번호(버전 벡터)가 있어 어느 버전이 다른 버전을 포함하는지 알 수 있고, 합칠 때 쓸 이전 버전을 몇 개 함께 담습니다. 파일이 없거나 읽을 수 없는 것은 삭제로 보지 않습니다. 지운 날은 빈 버전으로, 지운 사본은 `.cleared` 파일로 표시합니다. 테스트는 `cloudFolder`를 임시 폴더로 바꿉니다.

논문에 대한 대화와 번역은 날짜 항목이 아니라 첨부와 같은 길로 갑니다. 논문마다 아는 것을 모두 담은 파일 하나를 새 이름으로 쓰고, 그 안에 합쳐 넣은 이전 파일만 지웁니다. 한 번 쓴 파일은 고치지 않으므로 서로 덮어쓸 수 없고, 둘이 동시에 썼으면 다음에 읽는 컴퓨터가 합칩니다. 합치는 함수(`talks.join`)는 순서와 횟수에 상관없이 같은 결과를 내야 합니다. 대화를 지우면 `gone` 표시가 남고, 7일이 지난 임시 질문은 표시 없이 사라집니다. 읽은 파일과 보낸 상태는 대화 옆의 `synced.json`에 적어, 대화가 사라지거나 예전 상태로 돌아가면 다시 읽습니다. 1.24 이하는 쓰지 않는 첨부를 지우므로, 서버는 이 파일을 `files`가 아닌 `talks`로 알려 주고 Drive에서는 이름이 `paper`로 시작합니다. `itemFormat`과 `syncFormat`은 바뀌지 않았습니다.

일지 폴더를 옮기면 기본 위치의 `location.json`이 새 폴더를 가리킵니다. 복사본에는 `journal.json`을 마지막에 넣고, 전환하는 순간 이전 폴더의 `journal.json`은 `journal.moved.json`이 됩니다. 이전 폴더는 새 폴더를 연 다음 실행에서 지웁니다.

Google Drive 동기화를 빌드하려면 Google Cloud에서 Drive API를 켜고 ‘데스크톱 앱’ OAuth 클라이언트를 만들어 ID와 보안 비밀번호를 넣습니다. 요청하는 범위는 `openid`, `email`, `drive.appdata`입니다. 값이 없으면 앱은 정상으로 빌드되고 Google Drive 연결만 꺼집니다. ‘OAuth 동의 화면 → 대상’의 게시 상태가 ‘테스트 중’이면 등록한 테스트 사용자만 로그인할 수 있고 로그인이 7일 뒤 만료되므로 ‘앱 게시’로 ‘프로덕션’에 두세요. 위 범위는 민감하지 않아 심사가 필요 없습니다. 게시하려면 브랜딩에 홈페이지와 [개인정보처리방침](privacy.md) 주소를 먼저 넣습니다.

```sh
go build -ldflags "-X main.googleClientID=ID -X main.googleClientSecret=SECRET" -o Dayfolio ./app
```

릴리스는 저장소의 Actions 비밀 값 `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`을 사용합니다.

Notion은 보낸 Markdown을 자기 방식으로 다시 씁니다. 그래서 날마다 Notion이 돌려준 본문과, 그 본문이 담고 있는 Dayfolio의 글을 `notion-sync.json`에 함께 기억합니다. 양쪽 모두 자기 기억과 다를 때만 바뀐 것으로 보므로 서로 고쳐 쓰기를 반복하지 않습니다. 쓸 때는 달라진 줄만 정확한 문자열 치환으로 바꿔, Notion에서 넣은 서식과 블록을 남깁니다. Notion은 굵은 글씨를 `<b>`로, 파일명과 주소를 링크로, 코드 언어를 다른 이름으로 돌려주므로 `lineKeys`가 표기를 뺀 내용으로 같은 줄을 알아봅니다. 줄 목록은 전용 보기로 읽습니다. 유료 요금제가 아니면 Notion이 다른 방식의 조회를 한 시간에 열 번쯤만 받고, 사용자의 보기에는 날을 가리는 필터가 걸릴 수 있기 때문입니다. 시험은 [notionsync_test.go](../app/notionsync_test.go)의 모의 Notion을 쓰며, 모의의 표기와 `TestNotionRealAnswers`는 2026-12-30에 실제 Notion이 준 답을 따릅니다.

### 화면

| 파일 | 맡은 일 |
| --- | --- |
| [app.js](../app/web/app.js) | 달력과 하루의 기록 |
| [editor.js](../app/web/editor.js) | Markdown 글 상자. [묶어서 만든 파일](#글-편집기)입니다. |
| [views.js](../app/web/views.js) | 자료 보관함, 통계, 보고서 |
| [connect.js](../app/web/connect.js) | 연동과 백업 화면 |
| [extra.js](../app/web/extra.js) | 보관함 연결, 강의, Slack 전송 설정 |
| [spaces.js](../app/web/spaces.js) | 공동 공간 화면 |
| [sync.js](../app/web/sync.js) | 동기화 설정과 로그인 창 |
| [assistant.js](../app/web/assistant.js) | 연구 도우미의 대화 화면. 대화를 그리고 답변을 받는 함수는 `chats.js`도 씁니다. |
| [pdf.js](../app/web/pdf.js) | PDF 미리보기와 읽기 화면 |
| [notes.js](../app/web/notes.js) | 논문 주석의 카드와 목록, 그날의 ‘논문 주석’ |
| [cuts.js](../app/web/cuts.js) | 논문에서 가린 부분과 내 말, 주석을 넣은 PDF 사본 |
| [chats.js](../app/web/chats.js) | 논문 옆의 대화들 |
| [outline.js](../app/web/outline.js), [outline.html](../app/web/outline.html), [outline-window.js](../app/web/outline-window.js) | 목차표와 그 창 |
| [draw.js](../app/web/draw.js) | 그림판 |
| [documents.js](../app/web/documents.js) | Word와 한글 문서의 쪽 |

### 창과 배포

| 파일 | 맡은 일 |
| --- | --- |
| [Dayfolio.swift](../mac/Dayfolio.swift), [window_darwin.go](../app/window_darwin.go) | macOS 창 |
| [window_windows.go](../app/window_windows.go) | Windows 창 |
| [window.c](../linux/window.c), [window_linux.go](../app/window_linux.go) | Linux 창과 그 실행 |
| [release.py](../packaging/release.py) | 배포 파일 제작 |
| [dayfolio_remote.py](../packaging/dayfolio_remote.py) | 원격 Linux 서버용 초안 전용 MCP 서버 |
| [preview.py](../packaging/preview.py), [preview.js](../packaging/preview.js) | 체험판 |

글꼴 Pretendard Variable, 아이콘 Lucide, 글 상자에 쓰는 CodeMirror, PDF.js, 문서를 읽는 docx-preview와 rhwp의 라이선스는 [app/licenses/](../app/licenses)에 있습니다.
