// Offline, in-memory walkthrough. Excluded from the installed desktop packages.
const demoBlobs = new Map();
const demoState = {
  version: 2,
  rev: 'demo',
  projects: [
    { id: 'group-study', name: '공부', color: '#78838c' },
    { id: 'study', name: '기초 공부', color: '#4782ea', parent: 'group-study' },
    { id: 'reading', name: '논문 읽기', color: '#9166d8', parent: 'group-study' },
    { id: 'experiment', name: '실험', color: '#e89a43' },
    { id: 'meeting', name: '랩 미팅', color: '#17a48a' },
  ],
  entries: {},
};
const sampleNotes = [
  '회의 자료 정리',
  '실험 계획 검토',
  '논문 3절 읽기',
  '그림 캡션 수정',
  '평가 지표 비교',
  '하드웨어 구조 정리',
  '선행연구 표 작성',
  '발표 슬라이드 수정',
  '재현 실험 검토',
  '데이터 정리',
  '관련 논문 요약',
  '주간 미팅',
];
function exampleFile(name, kind, b) {
  const file = { name, kind, id: uid(), size: b.size };
  demoBlobs.set(file.id, URL.createObjectURL(b));
  return file;
}
for (let i = 310; i >= 0; i--) {
  const d = offset(selected, -i),
    k = dt(d).getDay();
  if (i && (k === 0 || k === 6 || (i * 41) % 17 < 6)) continue;
  let pr = demoState.projects[(i * 5 + Math.floor(i / 9)) % 4];
  let n = normalize();
  n.projects = [pr.id];
  n.work = sampleNotes[(i + Math.floor(i / 4)) % sampleNotes.length];
  if (!i) {
    n.work =
      '논문 3절에서 실험에 쓰인 **데이터 분할 기준**을 정리했다.\n- 분할 비율은 `8:1:1`, 사용자 단위로 나눔\n- 비교할 항목을 표로 만들고 랩 미팅에서 다룰 질문을 추림\n- [ ] 사용자 수가 적은 데이터셋도 확인';
    n.learn = '사용자별 샘플 수가 다를 때도 같은 지표로 비교할 수 있을까?';
    n.tasks = [{ text: '실험 조건을 정리한 표 공유하기', done: false }];
    n.projects = ['study', 'reading'];
    n.lectures = [
      { title: '선형대수 · 기저와 차원', url: 'https://ocw.mit.edu/', progress: '3강 · 23분 40초' },
    ];
  }
  if (!i || i % 3 === 0) {
    n.files.push(
      exampleFile(
        '논문 읽기 노트.md',
        'note',
        new Blob(['# 읽기 노트 예시\n\n' + n.work], { type: 'text/plain;charset=utf-8' }),
      ),
    );
  }
  if (i % 8 === 2)
    n.files.push(
      exampleFile(
        '비교표.csv',
        'result',
        new Blob(['조건,반복 횟수\nA,3\nB,5'], { type: 'text/plain;charset=utf-8' }),
      ),
    );
  if (i % 4 === 1) n.learn = '설정별 차이를 확인하고 추가로 비교할 항목을 적어 두었다.';
  if (i % 3 === 2) n.tasks = [{ text: i === 2 ? '학회 초록 보내기' : '결과 표 정리', done: i > 8 || i % 2 === 1 }];
  demoState.entries[d] = n;
}
let demoItems = [
  {
    id: 'demo1',
    date: selected,
    source: 'Codex · 예시',
    project: '기초 공부',
    text: '데이터 분할 스크립트의 입력 형식을 정리했다.',
    learn: '',
    next: ['실험 설정표 업데이트'],
  },
];
fileURL = (d, f) => demoBlobs.get(f.id);
api = async function (key, b = {}, bin = null, q = {}) {
  const db = demoState;
  // A post with files from this computer comes as a form.
  if (key === 'space' && bin instanceof FormData) b = { ...JSON.parse(bin.get('meta')), uploads: bin.getAll('file') };
  if (key === 'privacy') return { localOnly: b.write };
  if (key === 'host') return { ip: '예시', ips: [], port: '47831', host: false };
  if (key === 'space') return demoSpace(b);
  if (key === 'status')
    return {
      state: db,
      demo: true,
      localOnly: true,
      slack: { thursday: true },
      settings: { backup: '예시 폴더' },
      root: '미리보기 · 메모리',
      exe: 'Dayfolio',
      items: demoItems,
      os: 'darwin',
    };
  if (key === 'inbox') return { items: demoItems };
  if (key === 'prefs') return { settings: { ...prefs, ...b.prefs } };
  if (key === 'goals') {
    const goals = (db.goals ||= []), index = goals.findIndex((g) => g.id === b.goalItem.id);
    if (b.op === 'delete') {
      if (index >= 0) goals.splice(index, 1);
    } else if (index < 0) goals.push(b.goalItem);
    else goals[index] = b.goalItem;
  } else if (key === 'projects') {
    db.projects = b.projects;
    Object.assign(db.entries, b.left);
    for (const d in db.entries) {
      let n = db.entries[d];
      n.projects = n.projects.filter((x) => project(x));
    }
  } else if (key === 'upload') {
    let n = (db.entries[q.date] ||= normalize());
    const f = exampleFile(bin.name, q.kind, bin);
    if (crypto.subtle && bin.size < 64 * 1024 * 1024)
      f.sha256 = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', await bin.arrayBuffer())),
      )
        .map((v) => v.toString(16).padStart(2, '0'))
        .join('');
    if (!n.files.some((x) => materialID(x) === materialID(f))) n.files.push(f);
  } else if (key === 'reuse') {
    const f = db.entries[b.where].files.find((x) => x.id === b.id);
    const n = (db.entries[b.date] ||= normalize());
    if (b.project && !n.projects.length) n.projects.push(b.project);
    demoLink(n, f);
  } else if (key === 'save') {
    const v = normalize(b.entry);
    if (blank(v) && !v.parts.length) delete db.entries[b.date];
    else db.entries[b.date] = v;
    if (b.accept) demoItems = demoItems.filter((x) => x.id !== b.accept);
  } else if (key === 'sections') {
    db.sections = b.sections;
  } else if (key === 'dismiss') {
    demoItems = demoItems.filter((x) => x.id !== b.id);
  } else throw Error('데스크톱 앱에서 사용할 수 있는 기능입니다.');
  return { state: db };
};
const realHeader = header;
header = () => {
  realHeader();
  $('#bar .barTitle').insertAdjacentHTML(
    'beforeend',
    '<span class="tag demoTag">체험판 · 예시 데이터</span>',
  );
};
showStatus = () => {
  if ($('#saved'))
    $('#saved').innerHTML = '<span class="hint">체험판은 창을 닫으면 초기화됩니다.</span>';
};
document.addEventListener(
  'click',
  (e) => {
    const act = e.target.closest('[data-a]')?.dataset.a;
    if (
      [
        'askSlack',
        'applySlack',
        'postDeck',
        'testNotion',
        'link',
        'unlink',
        'slackToken',
        'slackReload',
        'notionPages',
        'toolAdd',
        'toolRemove',
        'serverSettings',
        'inviteUser',
        'inviteRoom',
        'askRevoke',
        'askKick',
        'leaveRoom',
        'folderEdit',
        'saveNotion',
        'notion',
        'notionget',
        'notionpost',
        'daynotion',
        'dailyDraft',
        'reportnotion',
        'pullbox',
        'folderDrop',
        'askserver',
        'savelocal',
        'restore',
        'showroot',
        'showbackup',
        'ssh',
        'git',
        'copycmd',
      ].includes(act)
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      modal(
        '데스크톱 앱에서 사용하세요',
        `<p>이 파일은 예시 데이터로 화면과 사용법을 살펴보는 체험판입니다. 실제 저장과 초대는 Mac 또는 Windows 앱에서 이용하세요. 서버에서 외부 초대를 켜면 친구는 별도 가입이나 NetBird 설치 없이 코드만으로 참여합니다.</p>`,
        btn('확인', 'close', '', 'primary'),
        'compact',
      );
    }
  },
  true,
);
document.addEventListener('DOMContentLoaded', () => {
  const obs = new MutationObserver(() => {
    for (const x of document.querySelectorAll('.settings input')) x.disabled = true;
  });
  obs.observe($('#main'), { subtree: true, childList: true });
});

function demoLink(n, f) {
  if (n.files.some((x) => materialID(x) === materialID(f))) return;
  const id = uid(),
    sha256 = materialID(f);
  demoBlobs.set(id, demoBlobs.get(f.id));
  n.files.push({ ...f, id, sha256 });
}
const demoDates = (k) =>
  Array.from({ length: 80 }, (_, i) => offset(dayNow(), -i)).filter((_, i) => i % k && i % 7 < 6);
const demoPeople = {
  me: { id: 'me', nick: 'Researcher', admin: true, days: demoDates(3) },
  jo: { id: 'jo', nick: '지우', days: demoDates(4) },
  da: { id: 'da', nick: '다현', days: demoDates(2) },
};
function demoPosts(study) {
  const text = study
    ? [
        '행렬의 열공간을 구하는 예제 두 개를 풀었습니다.',
        '선형 독립 조건을 정리하고 3강의 예제를 다시 풀었습니다.',
        '기저의 정의와 차원에 관한 질문을 적어 두었습니다.',
        '이번 주 범위는 2장까지입니다.',
        '영공간의 기저를 찾는 과정을 비교했습니다.',
        '연립방정식의 해가 존재하는 조건을 정리했습니다.',
        '정사영을 이용한 거리 계산 예제를 풀었습니다.',
        '다음 모임에서 풀 연습문제를 골랐습니다.',
        '선형변환을 행렬로 표현했습니다.',
        '정규직교기저를 만드는 순서를 복습했습니다.',
        '벡터의 내적과 각도의 관계를 그림으로 정리했습니다.',
        '부분공간이 되는 조건을 확인했습니다.',
        '전치행렬의 성질을 증명했습니다.',
        '가우스 소거법의 각 단계를 노트에 적었습니다.',
        '행렬의 곱을 열벡터의 결합으로 표현했습니다.',
        '직선과 평면을 매개변수로 나타냈습니다.',
        '선형결합을 이용한 예제를 풀었습니다.',
        '벡터의 덧셈과 스칼라 곱을 복습했습니다.',
      ]
    : [
        '목요일 발표용으로 비교표와 그래프를 한 장에 정리했습니다.',
        '재현 실험에서 확인할 조건 세 가지를 추렸습니다.',
        '평가 지표와 단위 표기를 맞췄습니다.',
        '다음 회의에서 논의할 질문을 모았습니다.',
      ];
  return Array.from({ length: study ? 18 : 10 }, (_, i) => ({
    id: uid(),
    author: ['jo', 'me', 'da'][i % 3],
    date: offset(selected, -[0, 0, 1, 3, 5, 6, 6, 7, 9, 10, 12, 14, 15, 18, 19, 21, 21, 24][i]),
    created: new Date(Date.now() - (i + 1) * 2600000).toISOString(),
    text: text[i % text.length],
    ask:
      i === 1
        ? study
          ? '같은 공간에서 기저를 바꾸면 좌표는 어떻게 달라질까요?'
          : '서로 다른 데이터셋의 결과를 같은 축으로 비교해도 될까요?'
        : '',
    next: i === 0 ? (study ? '4강 예제 3번 함께 풀기' : '본문에 실험 조건 추가하기') : '',
    files: i % 6 === 0 ? demoState.entries[selected].files.slice() : [],
    lectures: i % 5 === 1 && study ? demoState.entries[selected].lectures.slice() : [],
  }));
}
// Pictures of posts are in memory, so nothing is fetched.
sharedImage = async (room, post, f) => demoBlobs.get(f.id);
function demoDrawing() {
  const c = Object.assign(document.createElement('canvas'), { width: 640, height: 360 }),
    g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 640, 360);
  g.lineWidth = 4;
  g.lineCap = 'round';
  const arrow = (color, x, y) => {
    g.strokeStyle = color;
    g.beginPath();
    g.moveTo(120, 290);
    g.lineTo(x, y);
    g.stroke();
  };
  arrow('#1f2d33', 560, 290);
  arrow('#1f2d33', 120, 40);
  arrow('#2f6fd6', 430, 190);
  arrow('#d64541', 250, 80);
  const id = uid(),
    url = c.toDataURL('image/png');
  demoBlobs.set(id, url);
  return { id, name: '기저 그림.png', kind: 'other', size: url.length, sha256: id };
}
function demoReplies(post) {
  const rows = [
    ['jo', '기저를 바꿔도 벡터는 그대로이고 좌표만 달라진다고 이해했어요.'],
    ['me', '맞아요. 그림으로 그려 보면 이렇습니다.', [demoDrawing()]],
    ['da', '빨간 쪽 기저에서 좌표를 다시 계산해 볼게요.\n\n- 전이 행렬부터 구하기\n- 예제 3번에 적용'],
  ];
  return rows.map(([author, text, files = []], i) => ({
    id: uid(),
    parent: post.id,
    author,
    date: post.date,
    created: new Date(Date.parse(post.created) + (i + 1) * 420000).toISOString(),
    text,
    ask: '',
    next: '',
    files,
    lectures: [],
  }));
}
let demoTeam = {
  me: 'me',
  threads: true,
  people: demoPeople,
  edges: [
    { From: 'me', To: 'jo' },
    { From: 'jo', To: 'me' },
    { From: 'da', To: 'me' },
  ],
  rooms: {
    study: {
      id: 'study',
      mode: 'study',
      name: '선형대수 스터디',
      goal: '평일 아침 30분씩 공부하고, 목요일에는 질문을 모아 함께 풉니다.',
      owner: 'me',
      people: ['me', 'jo', 'da'],
      posts: demoPosts(true),
    },
    work: {
      id: 'work',
      mode: 'project',
      name: '주간 랩 미팅',
      goal: '매주 목요일 · 실험 결과와 발표 자료 정리',
      owner: 'me',
      people: ['me', 'jo', 'da'],
      posts: demoPosts(false),
    },
  },
};
{
  const posts = demoTeam.rooms.study.posts;
  posts.push(...demoReplies(posts[1]));
}
demoLink(
  (demoState.entries[offset(selected, -1)] ||= normalize()),
  demoState.entries[selected].files[0],
);
function demoSpace(b) {
  const r = demoTeam.rooms[b.room];
  let opened = '';
  switch (b.op) {
    case 'get':
      break;
    case 'join':
    case 'invite':
    case 'pair':
      throw Error('실제 연결은 데스크톱에서만 가능합니다.');
    case 'friend':
      demoTeam.edges.push({ From: 'me', To: b.peer });
      break;
    case 'unfriend':
      demoTeam.edges = demoTeam.edges.filter((e) => e.From !== b.peer && e.To !== b.peer);
      break;
    case 'days':
      demoPeople.me.days = b.days;
      break;
    case 'create': {
      if (!b.title) throw Error('공간 이름을 입력하세요.');
      const id = uid();
      opened = id;
      demoTeam.rooms[id] = {
        id,
        mode: b.mode,
        name: b.title,
        goal: b.goal,
        owner: 'me',
        people: ['me', b.peer].filter(Boolean),
        posts: [],
      };
      break;
    }
    case 'add':
      if (!r.people.includes(b.peer)) r.people.push(b.peer);
      break;
    case 'remove':
      r.posts = r.posts.filter((p) => p.id !== b.post && p.parent !== b.post);
      break;
    case 'publish': {
      const orig = r.posts.find((p) => p.id === b.post),
        local = normalize(demoState.entries[b.date]);
      const added = (b.uploads || []).map((u) => {
        const f = exampleFile(u.name, 'other', u);
        return { ...f, sha256: f.id };
      });
      const files = [...(orig?.files || []), ...local.files.filter((f) => b.files.includes(f.id)), ...added];
      const parent = orig ? orig.parent : b.parent;
      if (!b.text && !b.ask && !b.next && !files.length && !b.lectures.length)
        throw Error('기록 또는 자료를 추가하세요.');
      const post = {
        id: orig?.id || uid(),
        date: parent ? r.posts.find((p) => p.id === parent).date : b.date,
        parent,
        author: 'me',
        created: new Date().toISOString(),
        text: b.text,
        next: b.next,
        ask: b.ask,
        lectures: b.lectures,
        files,
      };
      if (orig) Object.assign(orig, post);
      else r.posts.push(post);
      break;
    }
    case 'download':
      demoLink((demoState.entries[b.date] ||= normalize()), b.shared);
      return { state: demoState };
    default:
      throw Error('데스크톱 앱에서 이용하세요.');
  }
  return { ...demoTeam, opened };
}

// Only the walkthrough starts on the example study. Desktop startup stays private.
hostInfo = { ip: '예시', ips: [], port: '47831', host: false };
setTeam(demoTeam);
view = 'spaces';
