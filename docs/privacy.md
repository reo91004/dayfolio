# 개인정보처리방침

Dayfolio는 내 컴퓨터에서 실행하는 연구 일지 앱입니다. 개발자가 운영하는 수집 서버, 분석 도구, 광고는 없습니다. 이 문서는 어떤 정보가 어디에 저장되고 어디로 나가는지 설명합니다. 시행일은 2027년 1월 1일입니다.

## 기본 상태

일지, 주간·월간 목표, 첨부 파일, 설정은 내 컴퓨터의 데이터 폴더에만 저장합니다. 계정은 필요 없습니다.

앱을 열 때와 하루에 한 번 GitHub에서 새 버전이 있는지 확인하고, 공동 공간을 쓸 때는 서버 주소를 GitHub에서 받습니다. 일지나 계정 정보는 보내지 않지만, 웹사이트를 열 때처럼 GitHub가 IP 주소를 볼 수 있습니다. 새 버전 확인은 ‘설정 → 일반’에서 끌 수 있습니다.

아래 기능은 직접 켰을 때만 동작합니다.

## Google Drive 동기화

| 받는 권한 | 쓰는 곳 |
| --- | --- |
| 이메일 주소(`openid`, `email`) | 어느 계정에 연결했는지 앱 화면에 보여 줍니다. 내 컴퓨터에만 저장합니다. |
| 앱 전용 데이터(`drive.appdata`) | 내 일지와 첨부 파일, 논문에 대해 묻고 답한 대화와 번역, 목차표의 모양을 내 Google Drive의 숨김 공간에 저장하고 내 다른 컴퓨터에서 읽습니다. |

- Dayfolio는 Drive의 다른 파일을 볼 수 없습니다.
- 동기화하는 일지는 내 컴퓨터의 앱과 Google 사이에서만 오갑니다. 개발자는 받지 않으며 광고, 판매, 분석, AI 학습에 쓰지 않습니다.
- 다른 컴퓨터에서 받은 일지도 이 컴퓨터의 일지가 됩니다. 아래의 Notion이나 연구 도우미 같은 연결을 직접 켜면 그 일지도 해당 서비스로 나갈 수 있습니다.
- 아래에서 기기 간 동기화하는 ‘일지’에는 주간·월간 목표, 논문에 대한 대화와 번역이 들어갑니다. 연구 폴더에 대한 대화는 올리지 않습니다.
- 일지는 암호화해 올리지만 그 열쇠도 같은 숨김 공간에 있습니다. 내 Google 계정에 접근할 수 있는 사람은 일지를 열 수 있습니다.
- 로그인 토큰은 macOS 키체인, Windows 암호화 저장소, Linux 보안 저장소에 둡니다. Linux에서 보안 저장소를 쓸 수 없으면 내 계정만 읽을 수 있는 파일에 두고 화면에 알립니다.

Google API에서 받은 정보의 사용과 전달은 [Google API 서비스 사용자 데이터 정책](https://developers.google.com/terms/api-services-user-data-policy)의 제한적 사용 요건을 따릅니다.

### 지우는 방법

1. ‘백업 및 동기화 → 내 기기끼리 동기화 → 보관된 사본’의 ‘사본 지우기’를 누르면 Drive의 사본을 지웁니다. Google Drive의 ‘설정 → 앱 관리’에서 Dayfolio의 숨겨진 앱 데이터를 지워도 됩니다.
2. ‘연결 해제’를 누르면 이 컴퓨터의 로그인 정보를 지웁니다. Linux 보안 저장소가 잠겨 있으면 예전 정보가 그 안에 남을 수 있으니 3번도 하세요.
3. [Google 계정의 연결 관리](https://myaccount.google.com/connections)에서 Dayfolio를 삭제하면 모든 컴퓨터의 권한이 사라집니다.

## 그 밖의 연결

| 기능 | 나가는 것 | 받는 곳 |
| --- | --- | --- |
| iCloud Drive 동기화 | 암호화한 일지와 첨부, 논문에 대한 대화와 번역, 목차표의 모양. 열쇠도 같은 폴더에 있습니다. | 내 iCloud Drive |
| 공동 공간 서버 동기화 | 내 비밀번호로 암호화한 일지와 첨부, 논문에 대한 대화와 번역, 목차표의 모양 | 참여한 공동 공간의 서버. 운영자는 항목의 수와 크기, 바뀐 시각을 볼 수 있지만 내용은 읽을 수 없습니다. |
| 공동 공간 | 닉네임, 직접 올린 글과 파일, 공개한 날짜 | 참여한 공동 공간의 서버. 멤버와 서버 운영자가 볼 수 있습니다. |
| Notion | 동기화하기로 한 일지와 보낸 보고서. 연구 기록을 조회하면 고른 페이지나 DB의 식별자와 검색 조건도 보냅니다. | 내가 고른 Notion 페이지 |
| 오늘 한 일 초안 만들기 | 선택 날짜와 프로젝트명, 체크한 자료의 제목·발췌와 출처 정보. 과거 일지나 기존 대화는 자동으로 포함하지 않습니다. ‘그대로 가져오기’는 AI로 전송하지 않습니다. | 내가 고른 CLI에 설정된 AI 서비스 |
| Slack | 직접 보낸 파일과 파일 이름. ‘새로 첨부한 발표 PPT 자동 전송’을 켜면 그 파일도 보냅니다. | 내가 고른 Slack 채널 |
| 연구 도우미, Claude Code, Codex, Gemini | 내가 쓴 메시지, 화면에 열어 둔 날짜, 도구가 읽은 연구 폴더의 내용. 연구 도우미는 저장된 일지도 읽을 수 있고, 따로 등록한 Claude Code와 Codex는 허용했을 때만 읽습니다. | 내가 고른 도구에 로그인해 둔 서비스(Claude Code는 Anthropic, Codex는 OpenAI, Gemini는 Google). 그 도구에 다른 제공자를 설정해 두었다면 그곳 |
| 논문에 질문하기와 번역 | 질문과 그 대화, 도구가 찾아 읽은 그 논문의 다른 대화, 논문의 파일 이름과 글자, 그 논문에 쓴 주석. 전체 요약을 선택하면 추출된 모든 쪽의 본문을 보냅니다. 한 쪽씩 번역할 때는 그 쪽과 앞뒤 쪽 일부의 글자만 보냅니다. 비공개로 심사하는 원고에는 쓰지 마세요. | 내가 고른 도구에 로그인해 둔 서비스(Claude Code는 Anthropic, Codex는 OpenAI, Gemini는 Google). 그 도구에 다른 제공자를 설정해 두었다면 그곳 |
| SSH | 파일과 기록을 읽는 명령 | 내가 등록한 서버 |

받는 서비스에는 그 서비스의 약관과 개인정보처리방침이 적용됩니다. 공동 공간 서버는 연구실이나 스터디에서 직접 운영하므로 올린 글을 지우거나 계정을 없애려면 그 서버의 운영자에게 요청하세요.

## 컴퓨터에서 지우기

앱을 끝내고 데이터 폴더를 지우면 일지와 설정이 사라집니다. 폴더 위치는 ‘설정 → 일반’에 나옵니다. 다른 프로그램으로 연 첨부 파일의 사본은 컴퓨터의 임시 폴더에 남고, 7일이 지나면 앱을 열 때 지웁니다. 도우미에게 묻고 답한 기록은 Claude Code, Codex, `agy`의 폴더에도 남으니 그 도구에서 지우세요. 로그인 정보는 그 전에 ‘연결 해제’로 지우세요.

## 문의와 변경

[GitHub 이슈](https://github.com/reo91004/dayfolio/issues)로 문의하세요. 이슈는 공개되므로 개인 정보를 적지 마세요. 내용이 바뀌면 이 문서를 고치며, 이전 내용은 GitHub의 변경 기록에서 볼 수 있습니다.

## Summary in English

Dayfolio is a research journal that runs on your own computer. The developer operates no server that collects data, and there is no analytics or advertising. If you turn on Google Drive sync, Dayfolio uses your email address only to show which account is connected, and the `drive.appdata` permission only to store your journal, with its attachments and your AI conversations about papers and translations of them, in the hidden app folder of your own Drive and to read them from there. It cannot see your other files. Sync sends this data only between the app on your computers and Google; it is not sold, not shared with the developer, and not used for advertising or to train AI models. If you turn on another connection yourself, such as Notion or an AI assistant, journal entries and conversations that arrived through sync can be sent to that service as part of your journal. If you ask an AI assistant about a paper, your question and its conversation, the name and text of the paper, your notes on it and other conversations of yours about it that the assistant looks up are sent to that service. If you have a page translated, the text of that page and a little of the pages around it are sent. Dayfolio's use and transfer of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements. You can delete the stored copy in the app (Backup and sync → stored copy → delete) or in Google Drive (Settings → Manage apps), and remove access at [myaccount.google.com/connections](https://myaccount.google.com/connections).
