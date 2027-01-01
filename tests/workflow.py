"""Run after building. Set DAYFOLIO_BIN and optionally CHROMIUM to full paths. Uses a fresh temp journal."""
import os,sys,subprocess,json,tempfile,zipfile,hashlib,atexit,datetime
from pathlib import Path
from playwright.sync_api import sync_playwright

FAKE_CLAUDE=r'''
import sys,json,subprocess,time
if sys.argv[1]!='-p':sys.exit(1)
prompt=sys.stdin.read()
def out(v):print(json.dumps(v),flush=True)
def say(t):out({'type':'stream_event','event':{'type':'content_block_delta','delta':{'type':'text_delta','text':t}}})
out({'type':'system','subtype':'init','session_id':'fake-session'})
if '기다려' in prompt:
 say('기다리는 중');time.sleep(60)
c=json.load(open(sys.argv[sys.argv.index('--mcp-config')+1]))['mcpServers']['dayfolio']
calls=[('list_files',{}),('read_file',{'path':'results.txt'}),('suggest_entry',{'text':'도우미가 정리한 결과','next':['시드 바꿔 다시']})]
lines=[{'jsonrpc':'2.0','id':i,'method':'tools/call','params':{'name':n,'arguments':a}} for i,(n,a) in enumerate(calls)]
r=subprocess.check_output([c['command'],*c['args']],input=''.join(json.dumps(x)+'\n' for x in lines).encode())
found=json.loads(r.splitlines()[1])['result']['content'][0]['text'].splitlines()[1]
for n,a in calls:out({'type':'assistant','message':{'content':[{'type':'tool_use','name':'mcp__dayfolio__'+n,'input':a}]}})
for t in ['## 결과\n\n- **정확도**: `',found,'`\n\n| 시드 | 값 |\n|---|---|\n| 7 | 0.91 |\n\n<img src=x onerror=alert(1)> [원문](javascript:alert(1)) [문서](https://example.com/a)']:say(t)
out({'type':'result','subtype':'success','is_error':False,'result':''})
'''

with tempfile.TemporaryDirectory(prefix="dayfolio-ui-") as tmp, sync_playwright() as pw:
 home=Path(tmp)
 env={**os.environ,'DAYFOLIO_HOME':str(home/'data')}
 # A stand-in for Claude Code that really reads through the MCP server Dayfolio gives it.
 if os.name!='nt':
  (home/'bin').mkdir()
  (home/'bin/claude').write_text('#!'+sys.executable+'\n'+FAKE_CLAUDE)
  (home/'bin/codex').write_text('#!/bin/sh\nexit 1\n');(home/'bin/agy').write_text('#!/bin/sh\nexit 1\n')
  for f in (home/'bin').iterdir():f.chmod(0o700)
  env['PATH']=str(home/'bin')+os.pathsep+env['PATH']
 binary=os.environ['DAYFOLIO_BIN']
 process=subprocess.Popen([binary,'--no-open'],stdout=subprocess.PIPE,env=env)
 atexit.register(process.terminate)
 base=process.stdout.readline().decode().strip()
 assert base
 webkit=os.getenv('BROWSER_ENGINE')=='webkit'
 b=pw.webkit.launch() if webkit else pw.chromium.launch(executable_path=os.getenv('CHROMIUM'),args=['--no-zygote','--disable-dev-shm-usage'])
 p=b.new_page(viewport={'width':1440,'height':940},locale='ko-KR')
 p.set_default_timeout(16000)
 errors=[]
 p.on('pageerror',lambda e: errors.append(str(e)))
 p.on('console',lambda msg: print(msg.text) if msg.type=='error' else None)
 p.goto(base)
 def click(a,v=None,root=''):
  # The settings have the sidebar to themselves, with one button that leads into them and one back.
  if a=='view' and (v in ('general','models','connect','backup'))!=bool(p.locator('.settings').count()):p.locator('[data-a='+('leaveSettings' if p.locator('.settings').count() else 'settings')+']').click()
  p.locator(root+'[data-a="'+a+'"]'+('' if v==None else '[data-v="'+v+'"]')).first.click()
  p.locator('.lock').wait_for(state='detached')
 def shot(name):
  if os.getenv('SHOTS'):p.screenshot(path=os.environ['SHOTS']+'/'+name+'.png',full_page=True)
 def exists(t):p.get_by_text(t,exact=False).first.wait_for(state='visible')
 def saved():p.get_by_text("저장됨",exact=True).wait_for()
 def load_files(selector,docs):
  p.set_input_files(selector,[dict(name=k,mimeType='application/octet-stream',buffer=v) for k,v in docs.items()])
  p.locator('.lock').wait_for(state='detached')
 def state():return json.loads((home/'data/journal.json').read_text())
 try:
  p.locator('#work').wait_for()
  # Any other value stops the wheel over the page in a macOS window, which no test browser shows.
  assert p.evaluate("getComputedStyle(document.documentElement).overscrollBehaviorY")=='auto'
  D=p.evaluate("selected");y,m,j=map(int,D.split('-'))
  date=datetime.date(y,m,j)
  first=date.replace(day=1)
  dt2=str(date-datetime.timedelta(days=1))
  click('pickprojects')
  p.check('[data-choose="study"]');p.check('[data-choose="reading"]');click('picksave')
  p.fill('#work .cm-content','논문 3절 정리\n실험 결과 비교')
  p.fill('#learn .cm-content','측정 단위와 표본 수를 확인하기')
  p.fill('[data-task="0"] .cm-content','서론 수정')
  p.press('[data-task="0"] .cm-content','Enter')
  p.fill('[data-task="1"] .cm-content','그래프 점검')
  p.check('[data-check="0"]')
  click('day',dt2,'.cal ')
  p.fill('#work .cm-content','다른 날 기록')
  click('today')
  assert p.locator('#work').evaluate('e=>e.value').startswith('논문 3절')
  assert p.is_checked('[data-check="0"]')
  data={'연구 노트.md':'메모 내용'.encode(),'example.pdf':b'%PDF-1.7\nTest doc','graph.csv':b'a,b\n1,2','x.html':b'<script>alert(1)</script>'}
  load_files('#files',data)
  exists('example.pdf')
  assert len(state()['entries'][D]['files'])==4
  # The files of a day are one row. What was just attached is in sight; folding and unfolding it is remembered.
  folded=lambda:not p.evaluate("$('.dayFiles details').open");fsum=p.locator('.dayFiles summary')
  assert not folded() and fsum.inner_text()=='자료 4개';fsum.click();assert folded();p.reload();p.locator('#work').wait_for();assert folded() and fsum.inner_text()=='자료 4개'
  fsum.click();assert not folded();p.reload();exists('example.pdf')
  # A list opens as a menu of the app: with the mouse, then with the keys. Escape leaves the dialog below open.
  kind=p.locator('.kindSelect').first;kind.click();p.locator('#picker .menuitem',has_text='논문·자료').click();assert kind.input_value()=='paper';saved()
  # Holding a key does not frame a list that was opened with the mouse.
  kind=p.locator('.kindSelect').first;kind.click();p.keyboard.press('Meta');assert p.locator('.kindSelect.clicked').count()==1 and p.locator('#picker').count()==0;kind.focus()
  for k in ('Enter','ArrowDown','Escape'):p.keyboard.press(k)
  assert kind.input_value()=='paper' and p.locator('#picker').count()==0
  p.evaluate('editProject()');p.locator('#pparent').click();assert p.locator('#picker [role=option] .dot').count();p.keyboard.press('Escape');assert p.locator('#picker').count()==0
  p.locator('#pparent').press('ArrowDown');p.keyboard.press('End');p.keyboard.press('Enter');assert p.input_value('#pparent');p.keyboard.press('Escape');assert p.locator('#pparent').count()==0
  # A label of one's own: made in the list of kinds, offered for other files, and gone with its last file.
  names=lambda:p.locator('#picker .menuitem').all_inner_texts()
  kind.click();p.locator('#picker .menuitem',has_text='새 라벨').click();p.fill('#labelName','회의록');p.keyboard.press('Enter');p.locator('#overlay .modal').wait_for(state='detached');saved()
  f=state()['entries'][D]['files'][0];assert kind.input_value()=='label:회의록' and f['kind']=='other' and [x['title'] for x in state()['entries'][D]['parts']]==['회의록']
  p.reload();exists('example.pdf');assert kind.input_value()=='label:회의록' and '[회의록]' in p.evaluate('dailyText(selected)')
  click('view','archive');click('kind','label:회의록');assert p.locator('.fileline').count()==1;click('kind','');click('view','home','#side ')
  other=p.locator('.kindSelect[data-kind]').nth(1);other.click();assert '회의록' in names();p.keyboard.press('Escape')
  kind.click();p.locator('#picker .menuitem',has_text='논문·자료').click();saved();p.wait_for_timeout(700);assert not state()['entries'][D].get('parts')
  p.reload();exists('example.pdf');other.click();assert '회의록' not in names();p.keyboard.press('Escape')
  # A day with two projects: each file belongs to both until one is chosen. The archive and the report of a project leave out what is of the other.
  dots=lambda i:p.locator('.fileline').nth(i).locator('.dot').count();owner=p.locator('[data-owner]').first;project=lambda name:p.locator(f'.projnav[title="{name}"]').click()
  assert dots(0)==2;owner.click();assert names()==['모두','기초 공부','논문 읽기'];p.locator('#picker .menuitem',has_text='논문 읽기').click();assert (dots(0),dots(1))==(1,2);saved()
  p.locator('[data-a=addsection]').click();assert 'reading' not in p.locator('#overlay .modal').inner_text();p.keyboard.press('Escape')
  p.reload();exists('example.pdf');assert dots(0)==1 and owner.input_value()=='reading'
  click('view','archive');assert p.locator('.fileline').count()==4 and p.locator('.fileline .tag').count()==7;project('기초 공부');assert p.locator('.shelf .material').count()==3
  assert '연구 노트.md' not in p.evaluate('weeklyText([selected])') and 'example.pdf' in p.evaluate('weeklyText([selected])')
  click('view','reports');exists('첨부 3개');click('reportKind','full');exists('첨부 4개');click('reportKind','weekly')
  # A project opens with its own page, and its large calendar is one button away.
  click('view','home','#side ');project('기초 공부');assert p.evaluate('view')=='project';click('projectpage','calendar');load_files('#files',{'기초.txt':b'x'});exists('기초.txt');assert p.locator('[data-owner]').last.input_value()=='study' and dots(4)==1
  p.locator('.fileline').last.locator('[data-a=rmfile]').click();click('unbind');owner.click();p.locator('#picker .menuitem',has_text='모두').click();saved();p.wait_for_timeout(700);assert not state()['entries'][D].get('parts')
  click('view','home','#side ')
  with p.expect_download() as down:p.locator('a[download]').first.click()
  assert Path(down.value.path()).read_bytes()==data['연구 노트.md']
  click('search');p.fill('#search','실험 결과 비교');p.keyboard.press('Enter');p.locator('.modal').wait_for(state='detached');p.locator('.lock').wait_for(state='detached');assert p.evaluate('selected')==D
  click('rmfile');click('unbind')
  assert len(state()['entries'][D]['files'])==3
  click('projectmenu','');click('projectadd');p.fill('#pname','새 연구');click('projectsave')
  assert len(state()['projects'])==5
  # A group: made with a right click in the free room, filled by dragging, folded, and never put on a day.
  row=lambda n:p.locator('.prjRow',has=p.locator(f'.projnav[title="{n}"]'))
  held=lambda n:next(x for x in state()['projects'] if x['name']==n)
  free=lambda:{'x':80,'y':p.locator('.prjArea').bounding_box()['height']-12}
  def drop(n,to,**at):row(n).drag_to(to,**at);p.locator('.lock').wait_for(state='detached')
  p.locator('.prjArea').click(button='right',position=free());click('groupadd');p.fill('#pname','묶음');click('groupsave')
  group=held('묶음')['id'];assert group.startswith('group-')
  drop('새 연구',row('묶음'));assert held('새 연구')['parent']==group
  drop('묶음',row('새 연구'));assert 'parent' not in held('묶음')
  p.locator('[data-fold]').click();assert row('새 연구').is_hidden()
  # What another window opens again is open here, too.
  p.evaluate('()=>{const was=prefs.folded;prefs.folded={};drawSide();prefs.folded=was}');assert row('새 연구').is_visible();p.evaluate('drawSide()');assert row('새 연구').is_hidden()
  p.reload();p.locator('#work').wait_for();assert row('새 연구').is_hidden()
  click('filter',group);click('projectpage','calendar');p.locator('.outside [data-a=pickprojects]').click();assert p.locator('[data-choose]').count()==5 and not p.locator(f'[data-choose="{group}"]').count()
  p.keyboard.press('Escape');click('view','home','#side ')
  p.locator('[data-fold]').click();drop('새 연구',p.locator('.prjArea'),target_position=free());assert 'parent' not in held('새 연구')
  # The edges of a row put a project before or after it, the menu moves it by one.
  order=lambda:[x['name'] for x in state()['projects'] if not x.get('parent')]
  was=order();head,tail=was[0],was[-1]
  drop(tail,row(head),target_position={'x':80,'y':3});assert order()==[tail]+was[:-1],order()
  h=row(head).bounding_box()['height'];drop(tail,row(head),target_position={'x':80,'y':h-3});assert order()==[head,tail]+was[1:-1],order()
  row(tail).click(button='right');click('projectup');assert order()[0]==tail
  row(tail).click(button='right');click('projectdown');assert order()[:2]==[head,tail]
  drop(tail,p.locator('.prjArea'),target_position=free());assert order()==was,order()
  row('묶음').click(button='right');click('projectdelete');click('projectremove');assert len(state()['projects'])==5
  # A project can take its journals along. A day of another project and a note on a paper stay.
  click('projectmenu','');click('projectadd');p.fill('#pname','지울 연구');click('projectsave')
  p.evaluate("""async()=>{const id=state.projects.find(x=>x.name==='지울 연구').id,other=state.projects[0].id;
   const put=async(date,e)=>state=(await api('save',{date,entry:normalize(e),base:entry(date)||normalize({})})).state;
   await put('2020-03-01',{work:'혼자',projects:[id]});await put('2020-03-02',{work:'함께',projects:[id,other]});
   await put('2020-03-03',{work:'주석',projects:[id],parts:[{id:'note-0123456789ab-a',title:'p',text:'남는 주석'}]});resetDraft();render()}""")
  row('지울 연구').click(button='right');click('projectdelete');assert '일지 2일도 함께 삭제' in p.locator('.withDays').inner_text() and '붙은 1일' in p.locator('.withDays').inner_text()
  p.locator('#withDays').check();shot('project-delete');assert p.locator('#overlay .warn').inner_text()=='일지 2일과 함께 삭제'
  # What another window wrote since the question came is not deleted with them. The question comes again.
  p.evaluate("async()=>api('save',{date:'2020-03-01',entry:normalize({...entry('2020-03-01'),learn:'그 사이'}),base:entry('2020-03-01')})")
  p.locator('#overlay [data-a=projectremove]').click();p.locator('.toast',has_text='일지가 바뀌었습니다').wait_for();s=state();assert len(s['projects'])==6 and s['entries']['2020-03-01']['learn']=='그 사이'
  p.keyboard.press('Escape');p.evaluate("async()=>{await reloadData();render()}");row('지울 연구').click(button='right');click('projectdelete');p.locator('#withDays').check();click('projectremove')
  s=state();assert len(s['projects'])==5 and [d for d in s['entries'] if d[:7]=='2020-03']==['2020-03-02','2020-03-03'],s['entries'].keys()
  assert s['entries']['2020-03-02']['work']=='함께' and not s['entries']['2020-03-03'].get('work') and s['entries']['2020-03-03']['parts'][0]['text']=='남는 주석'
  # The last copy of a paper stays with a note on it, on whatever day that is. A group never takes days along.
  assert p.evaluate("""()=>{const was=state.entries,sha='0123456789ab'.padEnd(64,'0'),paper=[{id:'f',name:'p.pdf',kind:'file',size:1,sha256:sha}],note=[{id:'note-0123456789ab-a',title:'p',text:'x'}];
   const left=(more)=>{state.entries={'2020-04-01':{files:paper,projects:['group-x']},'2020-04-02':{parts:note},...more};return emptied(['2020-04-01','2020-04-04'],Object.entries(state.entries))['2020-04-01'].files.length};
   try{return [left({}),left({'2020-04-03':{files:paper}}),left({'2020-04-04':{files:paper,parts:note}}),onlyIn('group-x').length]}finally{state.entries=was}}""")==[1,0,0,0]
  # Files over the window mark the day that takes them until they leave or are let go.
  over=lambda kind,sel:p.evaluate("""([kind,sel])=>{const t=new DataTransfer();t.items.add(new File(['a,b\\n3,4,5'],'drop.csv',{type:'text/csv'}));
   $(sel).dispatchEvent(new DragEvent(kind,{bubbles:true,cancelable:true,dataTransfer:t}))}""",[kind,sel])
  marked=lambda:p.evaluate("[!!$('#book.drag'),!!$('[data-a=upload].over'),!!$('[data-a=deck].over'),$('#dropNote')?.textContent||'']")
  over('dragenter','.board');over('dragover','.board');assert marked()[:3]==[True,True,False] and '첨부합니다' in marked()[3],marked()
  over('dragenter','#book [data-a=deck]');over('dragleave','.board');over('dragover','#book [data-a=deck]');assert marked()[1:3]==[False,True] and '발표 PPT' in marked()[3],marked()
  over('dragleave','#book [data-a=deck]');assert marked()==[False,False,False,''],marked()
  p.locator('#book .cm-content').first.click();had=p.evaluate("draft.work");over('dragover','#book .cm-content');over('drop','#book .cm-content');exists('drop.csv');saved()
  assert marked()==[False,False,False,''] and p.evaluate("draft.work")==had
  p.locator('.fileline',has_text='drop.csv').locator('[data-a=rmfile]').click();click('unbind')
  # A dragged column keeps its width, and a double click gives the usual one back.
  width=lambda:p.evaluate("$('#book').offsetWidth")
  usual=width();g=p.locator('.home > .grip').bounding_box();x=g['x']+g['width']/2
  p.mouse.move(x,400);p.mouse.down();p.mouse.move(x-90,400,steps=5);p.mouse.up();assert abs(width()-usual-90)<3
  p.reload();p.locator('#work').wait_for();assert abs(width()-usual-90)<3
  p.locator('.home > .grip').dblclick();assert width()==usual
  for keys,want in [('b',"document.body.matches('.noSide')"),('b',"!document.body.matches('.noSide')"),('3',"view==='archive'"),('1',"view==='home'"),('Alt+ArrowLeft',"selected<dayNow()"),('t',"selected===dayNow()"),('/',"!!$('.keyList')")]:
   p.keyboard.press('Control+'+keys);p.locator('.lock').wait_for(state='detached');assert p.evaluate(want),keys
  p.keyboard.press('Escape')
  click('view','archive')
  p.fill('#aq','example');assert p.locator('.fileline').count()==1
  click('view','stats');exists('연간 기록');shot('stats')
  click('view','reports');exists('다시 생성')
  report=lambda:p.locator('#reportText').evaluate('e=>e.value')
  assert '그래프 점검' in report()
  # A report changed by hand is still there after another one, until it is made anew.
  p.locator('#reportText .cm-content').click();p.keyboard.type('고친 글');click('reportKind','full');assert '고친 글' not in report();assert p.evaluate('unsent()');click('reportKind','weekly');assert '고친 글' in report()
  p.evaluate("()=>{const was=state.entries;state.entries={};reportBody();state.entries=was}");assert '고친 글' in report()
  p.evaluate("()=>{const was=entry(selected).work;state.entries[selected].work+=' 더';reportBody();state.entries[selected].work=was}");assert '일지가 바뀌었습니다' in p.locator('.report').inner_text()
  click('regen');assert '고친 글' not in report() and '바뀌었습니다' not in p.locator('.report').inner_text() and not p.evaluate('unsent()')
  p.locator('#reportText .cm-content').click();p.keyboard.type('가');assert p.evaluate('unsent()');p.keyboard.press('Backspace');assert not p.evaluate('unsent()')
  click('reportKind','full');p.fill('#rangeStart',dt2);p.fill('#rangeEnd',D);p.locator('#rangeEnd').blur()
  assert '다른 날 기록' in p.locator('#reportText').evaluate('e=>e.value')
  shot('report')
  p.evaluate('window.print=()=>window.didPrint=true')
  click('print')
  assert p.evaluate('window.didPrint')
  p.evaluate('window.didPrint=false');p.keyboard.press('Control+p')
  assert p.evaluate('window.didPrint')
  if not webkit:
   pdf=p.pdf(prefer_css_page_size=True,print_background=True)
   assert pdf.startswith(b'%PDF')
   if os.getenv('SHOTS'):Path(os.environ['SHOTS']+'/ui.pdf').write_bytes(pdf)
  click('view','connect')
  p.locator('#draftCard > summary').click();assert p.is_disabled('#allowRead')
  click('lockBox')
  assert not p.is_disabled('#allowRead')
  p.check('#allowRead');assert '--read' in p.locator('#commands').text_content()
  shot('connect')
  # MCP makes suggestions even if the journal UI and server are busy.
  messages=[
   {'jsonrpc':'2.0','method':'initialize','id':1,'params':{'protocolVersion':'2025-06-18'}},
   {'jsonrpc':'2.0','method':'notifications/initialized'},
   {'jsonrpc':'2.0','method':'tools/list','id':2},
   {'jsonrpc':'2.0','method':'tools/call','id':3,'params':{'name':'suggest_entry','arguments':{'date':D,'source':'Codex','project':'실험','text':'저장한 작업 요약','learn':'설계 질문','next':['노트 검토']}}}
  ]
  result=subprocess.check_output([binary,'mcp'],input=('\n'.join(json.dumps(x) for x in messages)+'\n').encode(),env=env)
  resp=[json.loads(l) for l in result.splitlines()]
  assert len(resp)==3 and len(resp[1]['result']['tools'])==1 and resp[-1]['result']['isError']==False
  click('inbox');click('review');click('accept')
  assert '저장한 작업 요약' in p.locator('#work').evaluate('e=>e.value')
  assert 'experiment' in state()['entries'][D]['projects']
  assert not list((home/'data/inbox').glob('*.json'))
  raw=[
    {'timestamp':D+'T06:00:00Z','type':'event_msg','payload':{'type':'agent_message','message':'Codex 작업'}},
    {'timestamp':D+'T07:00:00Z','type':'assistant','message':{'role':'assistant','content':[{'type':'text','text':'Claude 작업'},{'type':'thinking','thinking':'excluded'}]}},
    {'timestamp':dt2+'T06:00:00Z','type':'event_msg','payload':{'type':'agent_message','message':'excluded'}}
  ]
  load_files('#logfile',{'test.jsonl':b'\n'.join(json.dumps(x).encode() for x in raw)})
  assert p.input_value('#addText')=='Codex 작업\n\nClaude 작업'
  click('accept')
  print('Journal, attachment, dashboard, print, MCP, log ingestion OK')
  if os.getenv('CHECK_GIT'):
   repo=home/'repo'
   subprocess.run(['git','init','-q',str(repo)],check=True)
   subprocess.run(['git','-C',str(repo),'-c','user.name=Researcher','-c','user.email=example@example.test','commit','-q','--allow-empty','-m','로컬 커밋 검증'],check=True)
   def addfolder(path,host=''):
    p.fill('#folderPath',str(path));p.fill('#folderHost',host);click('folderSave')
   click('import');click('git');click('folderEdit',None,'#overlay ');addfolder(repo)
   click('import');click('git');click('fetchgit')
   assert '로컬 커밋 검증' in p.input_value('#addText')
   click('accept')
   print('Git OK')
  if os.getenv('CHECK_SSH'):
   if os.getenv('REMOTE_SIM_HOME'):
    remoteenv={**env,'HOME':os.environ['REMOTE_SIM_HOME']}
    msg=messages[-1]
    msg['params']['arguments']['text']='서버 작업 요약'
    msg['params']['arguments']['source']='Claude Code'
    out=subprocess.check_output([sys.executable,Path(__file__).parent.parent/'packaging/dayfolio_remote.py'], input=(json.dumps(msg)+'\n').encode(),env=remoteenv)
    assert not json.loads(out)['result']['isError']
    click('import');click('pullbox');p.fill('#pullhost','testlab');click('pull')
    exists('서버 작업 요약');click('review');click('accept')
    assert '서버 작업 요약' in p.locator('#work').evaluate('e=>e.value')
    click('import');click('pullbox');p.fill('#pullhost','testlab');click('pull')
    exists('새 초안이 없습니다');click('close')
    print('Remote MCP inbox (idempotent import) OK')
   click('view','connect');p.locator('#folderCard > summary').click();click('folderEdit',None,'#folderCard ');p.fill('#folderName','testlab');addfolder(repo,'testlab')
   click('view','home','#side ')
   click('import');click('git');p.select_option('#pick',label='testlab · testlab');click('fetchgit')
   assert '로컬 커밋 검증' in p.input_value('#addText');click('accept')
   path=home/"my file's notes.txt";path.write_text("SSH 원본 파일")
   click('import');click('ssh');p.fill('#path',str(path));click('fetchremote')
   assert p.input_value('#addText')=='SSH 원본 파일';click('accept')
   click('import');click('ssh');p.fill('#path',str(path));click('attachremote')
   exists("my file's notes.txt");print('SSH Git, file & text import OK')
  bef=state()
  shot('populated')
  click('view','backup');p.fill('#localBackup',str(home/'backup'));click('savelocal')
  back=next((home/'backup').glob('*.zip'))
  with zipfile.ZipFile(back) as z:
   assert json.loads(z.read('journal.json'))==bef
   for f in bef['entries'][D]['files']:
    assert hashlib.sha256(z.read(f'materials/{f["sha256"]}/{f["name"]}')).hexdigest()==f['sha256']
  if os.getenv('CHECK_SSH'):
   (home/'remote').mkdir()
   p.fill('#serverBackup','testlab');p.fill('#folderBackup',str(home/'remote'));click('askserver');click('saveserver')
   assert next((home/'remote').glob('*.zip')).read_bytes() in [f.read_bytes() for f in (home/'backup').glob('*.zip')]
   print('SFTP backup OK')
  click('view','home','#side ');click('daymenu');click('daydelete');click('clearentry');assert D not in state()['entries']
  click('view','backup');p.set_input_files('#zip',str(back));click('restoreok');exists('복원을 완료했습니다.')
  assert state()['entries'][D]['work']==bef['entries'][D]['work']
  assert len(state()['entries'][D]['files'])==len(bef['entries'][D]['files'])
  assert len(list((home/'data/rollback').glob('*.zip')))==1
  print('ZIP backup, restore, rollback OK')
  if os.name!='nt':
   lab=home/'lab project';lab.mkdir();(lab/'results.txt').write_text('accuracy=0.91\n');(lab/'.env').write_text('TOKEN=1\n')
   p.keyboard.press('Escape');click('view','connect');p.evaluate("$('#folderCard').open=true");click('folderEdit',None,'#folderCard ')
   # The path field lists folders: typing filters, a choice shows what is inside, Escape closes only the list.
   for d in ('lab project/runs','.cache'):(home/d).mkdir(parents=True,exist_ok=True)
   path=p.locator('#folderPath');row=p.locator('#suggestions [role=option]')
   # The text of a field can scroll while its dialog is still opening.
   p.evaluate("closeModal()");click('folderEdit',None,'#folderCard ');path.fill(str(home)+'/');path.evaluate("e=>e.dispatchEvent(new Event('scroll'))")
   row.filter(has_text='lab project').wait_for();assert not row.filter(has_text='.cache').count() and path.get_attribute('aria-expanded')=='true'
   path.press_sequentially('lab');assert row.all_inner_texts()==['lab project']
   if os.getenv('SHOTS'):p.screenshot(path=os.environ['SHOTS']+'/suggest.png') # a full-page one resizes, which closes the list
   path.press('ArrowDown');path.press('Enter');row.filter(has_text='runs').wait_for();assert path.input_value()==str(lab)+'/'
   row.filter(has_text='상위 폴더').click();row.filter(has_text='lab project').click();row.filter(has_text='runs').wait_for()
   path.press('Escape');assert not p.locator('#picker').count() and path.is_visible() and path.get_attribute('aria-expanded')=='false'
   path.click();row.first.wait_for();p.locator('#folderName').click();assert not p.locator('#picker').count()
   path.fill(str(home)+'/.');row.filter(has_text='.cache').wait_for()
   # An answer for a folder the field has left meanwhile does not take away what the arrow keys lit.
   held=[];p.route('**/api/folders*',lambda r:held.append(r));path.fill(str(lab)+'/runs/');p.wait_for_function("$('#picker .waiting')")
   path.fill(str(home)+'/');path.press('ArrowDown');lit=path.get_attribute('aria-activedescendant');assert lit and len(held)==1
   with p.expect_response('**/api/folders*'):held[0].continue_()
   p.unroute('**/api/folders*')
   p.wait_for_timeout(150);assert path.get_attribute('aria-activedescendant')==lit
   path.fill(str(home)+'/nowhere/');p.get_by_text('없거나 열 수 없는 폴더입니다').wait_for()
   p.fill('#folderPath',str(lab)+'/');p.fill('#folderName','실험 폴더');click('folderSave');exists('실험 폴더');shot('folders')
   click('view','home','#side ');p.locator('#side [data-a=view][data-v=assistant]').click();p.locator('#ai').wait_for()
   p.select_option('#aiFolder',label='실험 폴더');p.locator('[data-ai=consent]').wait_for();assert p.locator('#aiText').count()==0
   p.locator('[data-ai=consent]').click();p.locator('#aiText').wait_for()
   work=p.locator('#work').evaluate('e=>e.value')
   # Shift+Enter and the Enter that ends Hangul composition do not send.
   # Who answers and how long it thinks: on one button, which opens the choices. One goes on writing after it.
   pill=p.locator('#ai .aiPill');assert pill.inner_text()=='Claude Sonnet · low';pill.click();how=p.locator('#overlay .howMenu')
   how.locator('[type=range]').focus();p.keyboard.press('ArrowRight');assert how.locator('[type=range]').get_attribute('aria-valuetext')=='medium';how.locator('.stops span',has_text='high').first.click()
   how.locator('[value=opus]').check();assert pill.inner_text()=='Claude Opus · high'
   how.locator('[value=codex]').check();assert pill.inner_text()=='Codex · high' and how.locator('[value=astra]').count()==1;how.locator('.switch').check();assert pill.inner_text()=='Codex · high · Daybreak'
   # Gemini has fewer steps, and one of its models fewer still. The step that was chosen is kept for the others.
   steps=how.locator('.stops span');how.locator('.stops span',has_text='max').click();how.locator('[value=gemini]').check();assert pill.inner_text()=='Gemini Neon · xhigh' and steps.count()==4 and how.locator('.switch').count()==0
   how.locator('[value=carbon]').check();assert pill.inner_text()=='Gemini Carbon · high' and steps.count()==3 and p.evaluate("document.activeElement.value")=='carbon'
   how.locator('[value=codex]').check();assert pill.inner_text()=='Codex · max · Daybreak';steps.nth(2).click()
   # A change that is slow on its way, or whose answer is, does not undo the one that was made after it.
   p.evaluate("()=>{const real=window.fetch,slow=()=>new Promise(r=>setTimeout(r,300));window.fetch=async(...a)=>{const wait=String(a[1]?.body).includes('hydrogen');if(wait)await slow();const r=await real(...a);if(wait)await slow();return r}}")
   how.locator('[value=gemini]').check();how.locator('[value=hydrogen]').check();how.locator('[value=helium]').check();p.evaluate('prefsSent.then(()=>{})')
   assert pill.inner_text()=='Gemini Helium · high' and p.evaluate("prefs.ai.ask.models.gemini")==json.loads((home/'data/settings.json').read_text())['ai']['ask']['models']['gemini']=='helium';how.locator('[value=codex]').check()
   # What it got more of stays in sight.
   card,under=how.bounding_box(),pill.bounding_box();assert 0<card['y'] and card['y']+card['height']<=under['y'],(card,under)
   if os.getenv('SHOTS'):p.screenshot(path=os.environ['SHOTS']+'/how.png')
   how.locator('[value=claude]').check();assert how.locator('.switch').count()==0;p.keyboard.press('Escape');assert pill.inner_text()=='Claude Opus · high' and p.evaluate("document.activeElement===$('#aiText')")
   p.fill('#aiText','결과를 알려 줘');p.press('#aiText','Shift+Enter')
   p.evaluate("$('#aiText').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',keyCode:229,bubbles:true}))")
   assert p.locator('.msg').count()==0
   p.press('#aiText','Enter');p.locator('.aiDraft').wait_for(timeout=15000)
   assert p.locator('.msg.reply td').last.inner_text()=='0.91' and p.locator('.msg.reply code').first.inner_text()=='accuracy=0.91'
   assert p.locator('.msg.reply img').count()==0 and p.locator('.msg.reply a').evaluate_all('a=>a.map(x=>x.getAttribute("href"))')==['https://example.com/a']
   assert p.locator('#work').evaluate('e=>e.value')==work,'the assistant changed the journal'
   # An answer is as tall as what it says.
   assert p.evaluate("(()=>{const m=$('.msg.reply');return m.getBoundingClientRect().bottom-m.lastElementChild.getBoundingClientRect().bottom<30})()")
   exists('도구 요청 3건');shot('assistant')
   for width in (756,480):
    p.set_viewport_size({'width':width,'height':860});assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'),width;shot('assistant-%d'%width)
   assert p.locator('#ai').bounding_box()['y']<p.locator('#book').bounding_box()['y']
   p.set_viewport_size({'width':1440,'height':940})
   assert p.locator('#ai').bounding_box()['x']<p.locator('#book').bounding_box()['x']
   click('review',None,'#ai ');click('accept')
   assert '도우미가 정리한 결과' in p.locator('#work').evaluate('e=>e.value') and p.locator('#ai').count()==1
   exists('일지 초안은 처리했습니다.')
   p.locator('[data-ai=keep]').click();assert '정확도' in p.input_value('#addText');click('close',None,'#overlay ')
   p.fill('#aiText','기다려');p.press('#aiText','Enter');p.locator('#aiAnswer').get_by_text('기다리는 중').first.wait_for()
   p.fill('#learn .cm-content','답을 기다리며 쓰기');saved()
   # The next question is typed meanwhile, and the end of the answer leaves the box and the typing place alone.
   p.locator('#aiText').click();p.keyboard.type('abc')
   p.evaluate("$('[data-ai=stop]').click()");exists('중지했습니다');p.locator('[data-ai=send]').wait_for()
   p.keyboard.type('def');assert p.input_value('#aiText')=='abcdef';p.fill('#aiText','')
   # The tool itself ended, long before the stand-in would have: the app stored the stopped answer.
   for _ in range(50):
    if any(m.get('note')=='중지했습니다' for f in (home/'data/assistant').glob('*[!p].json') for m in json.loads(f.read_text())['messages']):break
    p.wait_for_timeout(100)
   else:raise AssertionError('the tool was not stopped')
   p.reload();p.locator('#side [data-a=view][data-v=assistant]').click();p.locator('#aiFolder').wait_for()
   p.select_option('#aiFolder',label='실험 폴더');exists('결과를 알려 줘');assert pill.inner_text()=='Claude Opus · high'
   # The settings have the same, and one for translations.
   click('view','models');assert p.locator('.settings .how').count()==2 and p.locator('[name=askModel]:checked').input_value()=='opus' and p.locator('[name=translateModel]:checked').input_value()=='sonnet';shot('models')
   click('view','assistant');p.locator('#aiText').wait_for()
   # A question that did not get out comes back above what was typed meanwhile.
   p.evaluate("()=>{window.realAsk=askTool;askTool=async()=>{ai.input='다음 질문';throw Object.assign(Error('끊김'),{unsent:true})}}")
   p.fill('#aiText','첫 질문');p.press('#aiText','Enter');p.locator('.toast.err',has_text='끊김').click();assert p.input_value('#aiText')=='첫 질문\n다음 질문';p.evaluate("()=>{askTool=realAsk}")
   # The same when the journal could not be stored before it.
   p.evaluate("()=>{window.realSave=saveNow;saveNow=async()=>{throw Error('저장 실패')}}");p.fill('#aiText','둘째 질문');p.press('#aiText','Enter');p.locator('.toast.err',has_text='저장 실패').click();assert p.input_value('#aiText')=='둘째 질문';p.evaluate("()=>{saveNow=realSave}");p.fill('#aiText','')
   p.locator('[data-ai=new]').click();p.locator('.msg').first.wait_for(state='detached')
   print('Research assistant OK')
  # A narrow window, half of a small screen, half of a large one, and a whole one.
  p.keyboard.press('Escape');click('view','home','#side ');p.fill('#work .cm-content','좁은 화면에서도 끝까지 보여야 하는 글입니다. '*4);saved()
  for width in (480,756,960,1440):
   p.set_viewport_size({'width':width,'height':860})
   inline=width>=1000
   for view in ('archive','stats','reports','spaces','settings','general','models','connect','backup','leaveSettings','assistant','home'):
    if not inline:p.locator('#bar [data-a=sidebar]').click()
    p.locator(f'#side [data-a={view}]' if 'ettings' in view else f'#side [data-a=view][data-v={view}]').click()
    p.locator('.sideOpen').wait_for(state='detached')
    if view=='connect':p.evaluate("$$('.service').forEach(e=>e.open=true)")
    assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'),(width,view)
    if view in ('general','models','connect','backup'):
     # The controls of a group end on one line.
     for edges in p.evaluate("[...document.querySelectorAll('.rows')].map(g=>[...new Set([...g.querySelectorAll(':scope>.line>:first-child:is(.grow,.control)~:last-child:is(.btn,.switch),:scope>.line>.control:last-child>input')].map(e=>Math.round(e.getBoundingClientRect().right)))])"):assert len(edges)<2,(width,view,edges)
   assert p.evaluate("$('#work .cm-scroller').clientHeight>=$('#work .cm-scroller').scrollHeight"),width
   if width>600:assert p.locator('#work').bounding_box()['y']<400,width
  # Period tasks sit above the whole calendar. The previous days' work is below it.
  for width,height in ((1200,1077),(1800,1078),(900,1077),(885,1077),(1440,860)):
   p.set_viewport_size({'width':width,'height':height})
   p.evaluate("async()=>{await new Promise(requestAnimationFrame);await Promise.allSettled(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished))}")
   layout=p.evaluate('''()=>{const rect=s=>document.querySelector(s).getBoundingClientRect();
     return [rect('.periodGoals').bottom<=rect('.cal').top, rect('.cal .cell:last-child').bottom<=rect('.cal').bottom+1,
             rect('.cal').bottom<=rect('.board .timeline').top, !document.querySelector('#miniGrass'),
             rect('.cal .cell').height<=rect('.cal .cell').width*1.10+1]}''')
   assert all(layout),(width,height,layout,p.evaluate("[innerWidth,$('#desk').clientWidth,$('#board').clientWidth,$('.cal .cell').getBoundingClientRect().toJSON()]"))
  p.set_viewport_size({'width':756,'height':860})
  p.locator('#bar [data-a=sidebar]').click();p.mouse.click(600,500);p.locator('.sideOpen').wait_for(state='detached')
  focus=lambda:p.evaluate("[!!document.activeElement.closest('#side'),!!document.activeElement.closest('#bar')]")
  p.locator('#bar [data-a=sidebar]').focus();p.keyboard.press('Enter');assert focus()==[True,False]
  p.keyboard.press('Escape');assert focus()==[False,True]
  # The usual shortcut opens the settings, also from the text, and leaves an open page of them alone.
  p.locator('#work .cm-content').focus();p.keyboard.press('Control+,');assert p.locator('.barTitle').inner_text()=='설정'
  click('view','backup','.settings ');p.fill('#localBackup','x');p.keyboard.press('Control+,');assert p.input_value('#localBackup')=='x'
  # News of the synchronization leaves alone what is not saved yet.
  p.evaluate("document.activeElement.blur();applySync({...app.sync,last:'2026-01-01T00:00:00Z'})");assert p.input_value('#localBackup')=='x'
  # A page on which something is selected is not drawn anew by what comes from elsewhere.
  assert p.evaluate("()=>{const s=getSelection();s.selectAllChildren($('#main'));const on=inUse();s.removeAllRanges();return !!on&&!inUse()}")
  # It is drawn when nothing is selected any more.
  assert p.evaluate("()=>{goView('archive');const s=getSelection(),row=$('#main').firstElementChild;s.selectAllChildren($('#main'));applySync({...app.sync,missing:['x']});const kept=$('#main').firstElementChild===row;s.removeAllRanges();applySync(app.sync);const drawn=$('#main').firstElementChild!==row&&!syncHeld;applySync({...app.sync,missing:[]});goView('backup');return kept&&drawn}")
  p.evaluate("editProject()");p.keyboard.press('Control+,');assert p.locator('#pname').count()==1
  p.keyboard.press('Escape');p.evaluate("goView('home')")
  # Text selected in a dialog may end beside it. A click beside it closes it.
  p.evaluate("editProject()");p.fill('#pname','새 과제');box=p.locator('#pname').bounding_box()
  p.mouse.move(box['x']+20,box['y']+9);p.mouse.down();p.mouse.move(5,300);p.mouse.up();assert p.input_value('#pname')=='새 과제'
  p.mouse.click(5,300);p.locator('#pname').wait_for(state='detached')
  click('import');p.locator('#overlay .menu').wait_for();p.set_viewport_size({'width':900,'height':860});p.locator('#overlay .menu').wait_for(state='detached')
  # Keeping the journal in Notion needs a sign-in, so the page is given that state.
  p.set_viewport_size({'width':756,'height':860})
  p.evaluate("""app.localOnly=false;app.links.notion={method:'oauth',name:'내 워크스페이스',page:'x',pageTitle:'연구 노트'};prefs.notion='x';goView('connect');$('#notionCard').open=true""")
  click('mirrorAsk');assert '일지 '+str(len(state()['entries']))+'일' in p.locator('#overlay .detail').inner_text();click('close')
  p.evaluate("""applyMirror({on:true,busy:false,url:'https://www.notion.so/x',last:new Date().toISOString(),error:'Notion에 연결할 수 없습니다',note:''})""")
  exists('지금 동기화');exists('동기화하지 못했습니다');assert p.get_by_text('한 컴퓨터에서만 켜세요').count()==0
  p.evaluate("app.sync.on=true;redraw('notion')");exists('한 컴퓨터에서만 켜세요')
  assert p.locator('#side [aria-label="Notion 동기화를 확인하세요"]').count()<=1
  for width in (480,756,960,1440):
   p.set_viewport_size({'width':width,'height':860})
   assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'),width
   assert p.evaluate("new Set([...document.querySelectorAll('#notionCard .line>:first-child.grow~:last-child.btn')].map(e=>Math.round(e.getBoundingClientRect().right))).size")<2,width
   p.locator('#notionCard').scroll_into_view_if_needed();shot('notion-'+str(width))
  print('Notion panel OK')
  assert not errors,errors
  print('Window sizes OK')
  # Sub-projects: a child from the row's button, a grandchild from the list, colours of one's own.
  p.set_viewport_size({'width':1440,'height':940});p.goto(base);p.locator('#work').wait_for();p.evaluate("goView('home')")
  def pid(name):return next(x['id'] for x in state()['projects'] if x['name']==name)
  def count(k):return p.locator('#side [data-a=filter][data-v="'+k+'"] .count').inner_text()
  # With the keyboard the focus comes back to the button that opened the dialog.
  p.mouse.move(700,5);p.locator('#side [data-a=projectchild][data-v=experiment]').focus();p.keyboard.press('Enter');p.locator('#pname').wait_for();p.keyboard.press('Escape')
  assert p.evaluate("document.activeElement.matches('#side [data-a=projectchild][data-v=experiment]')")
  p.locator('#side [data-a=filter][data-v=experiment]').hover();click('projectchild','experiment')
  assert p.input_value('#pparent')=='experiment'
  shot('project-new')
  p.fill('#pname','아주 긴 이름을 가진 센서 보정과 잡음 측정 실험');p.fill('#pown','#f4e04d');shot('project-dialog')
  assert p.is_checked('.palette .own [type=radio]');click('projectsave')
  child=pid('아주 긴 이름을 가진 센서 보정과 잡음 측정 실험')
  assert state()['projects'][-1]=={'id':child,'name':'아주 긴 이름을 가진 센서 보정과 잡음 측정 실험','color':'#f4e04d','parent':'experiment'}
  click('projectmenu','');click('projectadd');p.fill('#pname','잡음');p.select_option('#pparent',child);click('projectsave')
  leaf=pid('잡음')
  p.locator('#side [data-a=filter][data-v="'+child+'"]').hover();click('projectmenu',child);click('projectedit',child)
  assert p.is_checked('.palette .own [type=radio]') and p.input_value('#pown')=='#f4e04d'
  assert p.locator('#pparent option').evaluate_all('l=>l.map(o=>o.value)')==['','study','reading','experiment','meeting',pid('새 연구')]
  click('close')
  before=int(count('experiment'))
  old=str(date-datetime.timedelta(days=40))
  p.evaluate("async([d,k])=>{state=(await api('save',{rev:state.rev,date:d,base:normalize(),entry:{...normalize(),work:'손자 프로젝트의 기록',projects:[k]}})).state;resetDraft();render()}",[old,leaf])
  assert [count(k) for k in ('experiment',child,leaf)]==[str(before+1),'1','1']
  click('filter','experiment','#side ')
  assert p.evaluate('d=>days().includes(d)',old) and p.evaluate('days().length')==before+1
  p.mouse.move(700,500);shot('tree')
  click('view','stats');assert p.locator('.barsList > div').count()==3;shot('tree-stats')
  click('view','reports');p.fill('#rangeStart',old);p.locator('#rangeStart').blur()
  assert '손자 프로젝트의 기록' in p.locator('#reportText').evaluate('e=>e.value')
  # The list closes when the page scrolls, also when that is still on its way from the click's own scrolling.
  p.locator('#onlyProject').scroll_into_view_if_needed();p.wait_for_timeout(300)
  p.evaluate("toast('알림')");assert p.evaluate("()=>{const r=$('#onlyProject').getBoundingClientRect(),e=$('#toasts');e.style.cssText=`top:${r.top}px;left:${r.left+20}px;transform:none`;return document.elementFromPoint(r.left+30,r.top+10).id}")=='onlyProject'  # A notice does not take the click.
  p.locator('#onlyProject').click();assert p.locator('#picker [role=option]').nth(4).inner_text().endswith('센서 보정과 잡음 측정 실험')
  if os.getenv('SHOTS'):p.screenshot(path=os.environ['SHOTS']+'/tree-picker.png')
  p.keyboard.press('Escape')
  click('view','home','#side ');click('today')
  click('pickprojects');shot('tree-choose');click('close')
  p.set_viewport_size({'width':640,'height':860});click('sidebar',None,'#bar ');p.wait_for_timeout(400);shot('tree-640')
  p.locator('#side [data-a=filter][data-v="'+leaf+'"]').hover();shot('tree-640-hover')
  assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
  p.set_viewport_size({'width':1440,'height':940});p.goto(base);p.locator('#work').wait_for()
  assert p.evaluate("tag({name:'x',color:'#ffffff'})").count('25%')==1
  r=p.evaluate("api('projects',{rev:state.rev,known:state.projects,projects:state.projects.map(x=>x.id==='experiment'?{...x,parent:'"+leaf+"'}:x)}).catch(e=>e.message)")
  assert r=='상위 프로젝트를 확인하세요',r
  p.locator('#side [data-a=filter][data-v="'+child+'"]').hover();click('projectmenu',child);click('projectedit',child);click('projectdelete')
  exists('한 단계 위로');click('projectremove')
  assert {x['id']:x.get('parent') for x in state()['projects']}[leaf]=='experiment' and count('experiment')==str(before+1)
  assert not errors,errors
  print('Project tree OK')
  # ‘연구 일지’ shows every project's days, a project at the left only its own.
  X,Y=[str(first+datetime.timedelta(days=i)) for i in range(3) if first+datetime.timedelta(days=i)!=date][:2]
  click('projectmenu','');click('projectadd');p.fill('#pname','달력');click('projectsave');k=pid('달력')
  p.evaluate("async([x,y,k])=>{for(const[d,projects]of[[x,[k]],[y,[]]])state=(await api('save',{rev:state.rev,date:d,base:normalize(entry(d)),entry:{...normalize(),work:'달력 시험',projects}})).state;resetDraft();render()}",[X,Y,k])
  current=lambda:p.evaluate("[...document.querySelectorAll('#side [aria-current]')].map(e=>e.dataset.a+':'+e.dataset.v)")
  click('filter',k,'#side ');assert p.locator('.monthBox .marks .dot').count()==1 and p.locator('.recent button').all_inner_texts()==[p.evaluate('d=>short(d)',X)+'\n달력 시험'];click('projectpage','calendar');assert p.evaluate('selected')==X and current()==['filter:'+k]
  assert p.locator('#bar .toProject').inner_text()=='달력'
  cell=lambda d:p.locator('.cal [data-v="'+d+'"]')
  assert cell(X).locator('.snip').count()==1 and cell(Y).locator('.snip').count()==0 and p.locator('#book .outside').count()==0
  click('day',Y,'.cal ');assert p.evaluate('filter')==k
  exists('‘달력’에 없는 날의 기록입니다');shot('calendar-project')
  # The ring slides from the previous date in the old calendar's coordinates.
  p.evaluate("Promise.all(document.querySelector('.cal .ring').getAnimations().map(a=>a.finished))")
  p.set_viewport_size({'width':640,'height':860});shot('calendar-project-640')
  # Let the calendar resize handler and the activity grid's ResizeObserver finish first.
  p.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))')
  assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'),p.evaluate('[innerWidth,document.documentElement.scrollWidth]')
  p.set_viewport_size({'width':1440,'height':940})
  assert state()['entries'][Y]['projects']==[]
  click('tagfilter');p.locator('#book .outside').wait_for(state='detached');saved()
  assert state()['entries'][Y]['projects']==[k] and cell(Y).locator('.snip').count()==1
  # Statistics and reports are narrowed on their own page. In the sidebar the same project opens its page from there too.
  click('view','stats');assert p.evaluate('filter')==k;p.locator('#onlyProject').wait_for();shot('stats-project')
  for v in ('stats','reports'):click('view',v,'#side ');click('filter',k,'#side ');p.locator('#study .shelf').wait_for();assert p.evaluate('[view,filter]')==['project',k]
  click('view','home','#side ');assert p.evaluate('filter')=='' and current()==['view:home']
  click('filter',k,'#side ');p.evaluate('d=>goDate(d)',D);assert p.evaluate('filter')==''
  print('Project calendar OK')
  # The sections of a day: renamed for one day or all of them, taken away, added and edited as a list.
  def settle():p.locator('#overlay .modal').wait_for(state='detached');p.locator('.lock').wait_for(state='detached')
  def rename(k,text,every=False):
   click('title',k,'#book ');p.fill('#titleText',text)
   if every:p.check('#titleAll')
   p.press('#titleText','Enter');settle()
  def add(name,every=False):
   click('addsection',None,'#book ');p.fill('#newSection',name)
   if every:p.check('#titleAll')
   p.press('#newSection','Enter');settle()
  def titles():return [t.split(' · ')[0] for t in p.locator('#book [data-a=title]').evaluate_all("xs=>xs.map(x=>x.dataset.v==='files'?x.closest('.dayFiles').querySelector('.fileSum').dataset.name:x.innerText)")]
  def go(d):p.evaluate("d=>run(()=>goDate(d))",d);p.locator('.lock').wait_for(state='detached')
  def day(d):return state()['entries'].get(d,{})
  def parts(d):return {x['id']:x for x in day(d).get('parts',[])}
  standard=['오늘 한 일','배운 점과 질문','다음 할 일','첨부 자료']
  E,F=[str(date+datetime.timedelta(days=i)) for i in (400,401)]
  p.fill('#work .cm-content','제목 시험');p.fill('#learn .cm-content','원래 있던 배움');saved()
  assert titles()==standard
  click('title','work','#book ');assert p.is_disabled('#overlay [data-a=partoff]');p.keyboard.press('Escape')
  rename('work','실험 기록')
  assert parts(D)['work']['title']=='실험 기록' and titles()[0]=='실험 기록' and 'sections' not in state()
  assert p.locator('#work .cm-content').get_attribute('aria-label')=='실험 기록'
  assert '## 실험 기록\n' in p.evaluate('dailyText(selected)')
  rename('learn','읽은 것',True)
  assert state()['sections'][1]['title']=='읽은 것' and titles()[1]=='읽은 것'
  go(E);assert titles()==['오늘 한 일','읽은 것']+standard[2:] and E not in state()['entries']
  add('회의 메모',True);own=state()['sections'][-1]['id'];box='#part-'+own+' .cm-content'
  assert p.evaluate("document.activeElement.closest('md-text').id")=='part-'+own and E not in state()['entries']
  p.fill(box,'- [ ] 새 항목의 할 일');saved();assert parts(E)[own]['text']=='- [ ] 새 항목의 할 일'
  add('그날만');extra=[k for k in p.evaluate('draft.parts.map(x=>x.id)') if k!=own][-1]
  p.fill('#part-'+extra+' .cm-content','하루만 쓰는 항목');saved()
  def lecture():
   click('addsection',None,'#book ');click('lecture',None,'#overlay ');p.fill('#lectureURL','https://example.org/1');p.fill('#lectureTitle','강의 하나');click('saveLecture');settle()
  lecture();assert titles()[3]=='강의';click('rmlecture','0','#book ');click('deleteLecture','0','#overlay ');settle();assert '강의' not in titles()
  click('addsection',None,'#book ');assert p.locator('#overlay [data-a=lecture]').inner_text()=='강의 추가';p.keyboard.press('Escape')
  p.evaluate("addPart(draft,'lectures').off=true;mark()");saved()
  assert titles()==['오늘 한 일','읽은 것','다음 할 일','첨부 자료','회의 메모','그날만'] and parts(E)['lectures']['off']
  assert p.evaluate("summary(entry(selected))")=='새 항목의 할 일',p.evaluate("summary(entry(selected))")
  report=p.evaluate("weeklyText([selected])");assert '회의 메모' in report,report
  go(F);assert titles()==['오늘 한 일','읽은 것','다음 할 일','첨부 자료','회의 메모']
  click('todos');p.locator('#overlay .todo',has_text='새 항목의 할 일').locator('input').check();p.locator('.lock').wait_for(state='detached')
  assert parts(E)[own]['text']=='- [x] 새 항목의 할 일'
  p.keyboard.press('Escape')
  # What another window writes on a day while a menu or the dialog is open here.
  def elsewhere(d,part,text):
   p.evaluate("([d,id,text])=>{const was=normalize(entry(d)),x=normalize(entry(d));setText(x,id,text);return api('save',{date:d,entry:x,base:was})}",[d,part,text])
  elsewhere(E,own,'- [ ] 전화');p.wait_for_timeout(700)
  click('todos');elsewhere(E,own,'참고 [1] 전화\n\n- [x] 전화 받기\n- [ ] 전화')
  call=p.locator('#overlay .todo',has_text='전화').locator('input')
  call.check();p.locator('.lock').wait_for(state='detached');p.wait_for_timeout(300);assert parts(E)[own]['text']=='참고 [1] 전화\n\n- [x] 전화 받기\n- [x] 전화',parts(E)[own]
  call.uncheck();p.locator('.lock').wait_for(state='detached');p.wait_for_timeout(300);assert parts(E)[own]['text']=='참고 [1] 전화\n\n- [x] 전화 받기\n- [ ] 전화',parts(E)[own]
  p.keyboard.press('Escape');elsewhere(E,own,'- [x] 새 항목의 할 일');p.wait_for_timeout(700)
  click('search');p.fill('#search','하루만 쓰는');assert p.locator('#found .entryLine').count()==1;p.keyboard.press('Escape')
  # The list: order, off, a new one, a removed one whose text stays, and back to the standard.
  go(E);click('daymenu');click('sections',None,'#overlay ')
  p.locator('[data-section="0"]').fill('한 일')
  p.locator('[data-a=sectiondown][data-v="0"]').click();p.locator('.lock').wait_for(state='detached')
  assert p.input_value('[data-section="1"]')=='한 일'
  p.locator('[data-shown="3"]').uncheck()
  i=p.locator('[data-section]').count()-1
  p.locator('[data-a=sectiondrop][data-v="'+str(i)+'"]').click();p.locator('.lock').wait_for(state='detached')
  click('sectionadd');p.keyboard.type('다음 주');p.set_viewport_size({'width':640,'height':860});shot('sections-640')
  assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
  p.set_viewport_size({'width':1440,'height':940});click('sectionssave');settle()
  got=[(x['title'],x.get('off',False)) for x in state()['sections']]
  assert got==[('읽은 것',False),('한 일',False),('다음 할 일',False),('강의',True),('첨부 자료',False),('다음 주',False),('회의 메모',True)],got
  assert '회의 메모' in titles() and titles()[:2]==['읽은 것','한 일'],titles()
  go(F);assert '회의 메모' not in titles() and '강의' not in titles()
  lecture();assert '강의' in titles()
  # A removed item with text stays, which can make one more than the limit. That list can still be changed.
  sizes=p.evaluate("""async()=>{const send=async(l)=>{state=(await api('sections',{sections:l,knownSections:state.sections||[]})).state;return state.sections.length},out=[],known=state.sections;
   out.push(await send([...standardSections,...Array.from({length:15},(_,i)=>({id:'f'+i,title:'칸 '+i}))]));
   out.push(await send(state.sections.map((x,i)=>i?x:{...x,title:'바꾼 이름'})));
   out.push(await send([...state.sections,{id:'more',title:'하나 더'}]).catch((e)=>e.message));await send(known);return out}""")
  assert sizes==[21,21,'항목은 20개까지 만들 수 있습니다'],sizes
  go(E);click('daymenu');click('sections',None,'#overlay ');click('sectionreset');click('sectionssave');settle()
  assert [(x['title'],x.get('off',False)) for x in state()['sections']][5:]==[('회의 메모',True)]
  assert '회의 메모' in titles()
  # A redraw leaves the texts their undo, and shows what another window wrote meanwhile.
  p.click('#work .cm-content');p.keyboard.type('지울 문단');p.keyboard.press('ControlOrMeta+A');p.keyboard.press('Backspace');saved()
  click('daymenu');click('sections',None,'#overlay ');p.locator('[data-shown="3"]').uncheck();elsewhere(E,'learn','다른 창의 글');p.locator('[data-shown="1"]').uncheck();click('sectionssave');settle()
  assert p.evaluate("$('#learn').value")=='다른 창의 글' and '강의' not in titles(),titles()
  p.click('#work .cm-content');p.keyboard.press('ControlOrMeta+Z');assert p.evaluate("$('#work').value")=='지울 문단'
  p.keyboard.press('ControlOrMeta+A');p.keyboard.press('Backspace');elsewhere(E,'learn','');p.wait_for_timeout(700)
  click('daymenu');click('sections',None,'#overlay ');click('sectionreset');click('sectionssave');settle()
  p.set_viewport_size({'width':756,'height':860});shot('day-756');p.set_viewport_size({'width':640,'height':860});shot('day-640')
  assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
  p.set_viewport_size({'width':1440,'height':940})
  # Without its text the day counts as empty. What was chosen for its items stays until the day is deleted.
  p.fill('#part-'+own+' .cm-content','');p.fill('#part-'+extra+' .cm-content','');saved()
  assert p.evaluate("d=>!!entry(d)&&blank(entry(d))&&!days().includes(d)",E) and parts(E)[extra]['title']=='그날만'
  click('daymenu');click('daydelete');click('clearentry');settle();assert E not in state()['entries']
  rename('learn','오늘 읽은 논문');go(F);go(E);assert titles()[1]=='오늘 읽은 논문'
  p.reload();p.locator('#work').wait_for();go(E);assert titles()[1]=='오늘 읽은 논문' and p.evaluate("d=>$('.cell[data-v=\"'+d+'\"] .marks')",E) is None
  # Templates: made from the gear of a day, chosen for another one, changed, and removed.
  def templates():return {x['title']:x for x in state()['sections'] if x['id'].startswith('template-')}
  click('sections',None,'#book ');click('templateadd');assert p.evaluate("document.activeElement.id")=='templateName'
  click('sectionssave');p.locator('.toast').first.wait_for();assert p.locator('#templateName').count()==1
  p.fill('#templateName','논문 읽는 날')
  for i in (2,3):p.locator(f'[data-shown="{i}"]').uncheck()
  p.locator('[data-a=sectionup][data-v="1"]').click();p.locator('.lock').wait_for(state='detached');shot('templates')
  click('sectionssave');settle();T=templates()['논문 읽는 날']
  assert T['items'].split(' ')[:3]==['learn','work','files'] and p.input_value('#dayTemplate')==T['id'],T
  assert titles()[:3]==['오늘 읽은 논문',titles()[1],'첨부 자료'] and '강의' not in titles()
  go(F);assert p.input_value('#dayTemplate')=='' and '다음 할 일' in titles()
  p.locator('#dayTemplate').click();p.locator('#picker .menuitem',has_text='논문 읽는 날').click();saved()
  assert '다음 할 일' not in titles() and T['id'] in parts(F),titles()
  p.fill('#work .cm-content','읽은 논문');saved();p.reload();p.locator('#work').wait_for();go(F);assert '다음 할 일' not in titles()
  assert '다음 할 일' not in p.evaluate('dailyText(selected)')
  add('핵심 문장',True);assert '핵심 문장' in titles() and len(templates()['논문 읽는 날']['items'].split(' '))==len(T['items'].split(' '))+1
  go(D);assert '핵심 문장' not in titles();go(F)
  click('sections',None,'#book ');assert p.input_value('#templateName')=='논문 읽는 날';click('templatedrop');click('sectionssave');settle()
  assert not templates() and p.locator('#dayTemplate').count()==0 and '다음 할 일' in titles() and '핵심 문장' not in titles()
  click('sections',None,'#book ');click('sectionreset');click('sectionssave');settle();assert 'sections' not in state()
  click('daymenu');click('daydelete');click('clearentry');settle();go(E);click('daymenu');click('daydelete');click('clearentry');settle()
  go(D);rename('work','아주 긴 제목을 마흔 글자 가까이 적어서 좁은 화면을 확인합니다')
  p.set_viewport_size({'width':640,'height':860});shot('title-long-640')
  assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
  p.set_viewport_size({'width':1440,'height':940})
  assert not errors,errors
  print('Day sections OK')
  def until(js):
   for _ in range(80):
    if p.evaluate('()=>!!('+js+')'):return
    p.wait_for_timeout(50)
   raise AssertionError(js)
  # A project's page: its files, one card each. What is added there belongs to today and to the project.
  G=str(date-datetime.timedelta(days=100))
  click('projectmenu','');click('projectadd');p.fill('#pname','공부');click('projectsave');s=pid('공부')
  # Today has one other project, whose files stay its own.
  go(D);p.evaluate("draft.projects=['experiment'];draft.parts=draft.parts.filter(x=>!x.id.startsWith('of-'));mark()");saved();today=day(D);assert today['files']
  go(G);p.fill('#work .cm-content','그날의 기록');saved();was=day(G)
  click('filter',s,'#side ');assert p.evaluate('[view,selected]')==['project',D] and current()==['filter:'+s]
  exists('아직 자료가 없습니다');assert p.locator('#archive .material').count()==0 and p.locator('#study [data-a=kind]').count()==0
  load_files('#files',{'공부.pdf':b'%PDF-1.7\nstudy'})
  rows=p.locator('#archive .material');assert rows.count()==1 and rows.locator('.tag').count()==0 and day(G)==was
  owners=lambda name:p.evaluate("name=>ownersOf(entry(dayNow()),entry(dayNow()).files.find(f=>f.name===name))",name)
  assert day(D)['projects']==today['projects']+[s] and owners('공부.pdf')==[s]
  # Files dropped on the page go the same way.
  over('dragover','#study');assert p.evaluate("!!$('#study.drag')") and p.locator('#dropNote').inner_text()==f'놓으면 {m}월 {j}일에 첨부합니다'
  over('drop','#study');exists('drop.csv');assert rows.count()==2 and owners('drop.csv')==[s] and p.locator('#study [data-a=kind]').count()==3
  click('kind','paper','#study ');assert rows.count()==1;click('kind','','#study ')
  # The number of notes on a paper, the latest comment on it and the day that it was last studied.
  p.evaluate("async()=>{const sha=materialID(draft.files.find(f=>f.name==='공부.pdf')).slice(0,12);Object.assign(addPart(draft,`note-${sha}-a`),{title:'핵심',text:`> 문장\\n> [공부 1쪽](#pdf-${sha}-1)\\n\\n**마지막** 메모`});mark();await saveNow();prefs.pdfPages={[sha]:3};drawArchive()}")
  paper=rows.filter(has_text='공부.pdf');assert paper.locator('.latest').inner_text()=='마지막 메모' and '3쪽까지 · 주석 1개' in paper.inner_text(),paper.inner_text()
  for width in (720,820,1440):
   p.set_viewport_size({'width':width,'height':900});assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'),width;shot('project-%d'%width)
  p.set_viewport_size({'width':1440,'height':940})
  # Its last day leads to that day, whose row has the paper and leads back through the project's name.
  paper.locator('.lastDay').click();p.locator('#book').wait_for();assert p.evaluate('[view,filter,selected]')==['home',s,D]
  fsum.click() if not folded() else None
  assert '논문 주석 1개' in fsum.inner_text() and p.locator('#dayNotes .paperRow').count()==1
  fsum.click();assert '주석 1개' in p.locator('#dayNotes .paperRow').inner_text();shot('day-unfolded')
  click('openproject',s,'#book ');assert p.evaluate('view')=='project' and rows.count()==2
  click('view','home','#side ');assert p.evaluate('[view,filter]')==['home','']
  go('2001-01-01');assert fsum.inner_text()=='첨부 자료' and p.locator('.dayFiles [data-a=upload]').is_visible() and p.locator('#dayNotes .paperRow').count()==0
  # Its page shows the month, what is left to do and what was written last. Another month is only looked at. A day and
  # the large calendar lead back to where the page was left.
  p.evaluate("async([d,s])=>{state=(await api('save',{date:d,base:normalize(entry(d)),entry:{...normalize(),projects:[s],work:'열흘 전 기록',tasks:[1,2,3,4].map(i=>({text:'남은 '+i,done:false}))}})).state;resetDraft();render()}",[X,s])
  click('filter',s,'#side ');left=p.locator('.left .todo');assert left.count()>=4 and p.locator('.recent button').count()==2 and p.locator('.monthBox .now .marks .dot').count()>=1
  one=left.filter(has_text='남은 2');had=int(p.locator('.left h2 span').inner_text());one.locator('input').check();until(f"entry('{X}').tasks[1].done");until(f"+$('.left h2 span').textContent==={had-1}");assert one.count()==1 and '남은 2' in one.inner_text() and one.locator('input').is_checked()
  one.locator('input').uncheck();until(f"!entry('{X}').tasks[1].done");one.locator('input').check();until(f"entry('{X}').tasks[1].done")
  # The previous month's last week can include today in a cell marked 'other'.
  click('month','-1','#study ')
  assert p.locator('.monthBox .cal').get_attribute('data-month')==str(first-datetime.timedelta(days=1))[:7]
  assert p.evaluate('[view,selected]')==['project',D] and p.locator('.monthBox .now:not(.other)').count()==0 and p.locator('.left .todo.done').count()==1
  click('month','1','#study ')
  p.set_viewport_size({'width':760,'height':420});p.evaluate('scrollTo(0,150)');before=p.evaluate("()=>{const at=[month,scrollY];$('.monthBox .link').click();return at}");p.locator('#book').wait_for();assert p.evaluate('[view,filter,scrollY]')==['home',s,0]
  click('projectpage','','#bar ');now=p.evaluate('[view,month,scrollY]');assert now==['project']+before and before[1]>0 and p.locator('.left .todo.done').count()==0,(now,before);p.set_viewport_size({'width':1440,'height':940})
  p.locator('.recent button',has_text='열흘 전').click();p.locator('#book').wait_for();assert p.evaluate('[view,filter,selected]')==['home',s,X]
  click('projectpage','','#bar ');click('filter','','#bar ');assert p.evaluate('[view,filter]')==['home','']
  # A group only gathers the files below it.
  p.evaluate("async k=>{await saveProjects([...state.projects.map(x=>x.id===k?{...x,parent:'group-t'}:x),{id:'group-t',name:'분류',color:'#78838c'}]);render()}",s)
  click('filter','group-t','#side ');assert rows.count()==2 and rows.first.locator('.tag').count()==1 and p.locator('#study [data-a=upload]').count()==0
  click('view','home','#side ')
  assert not errors,errors
  print('Project page OK')
  # Keys without ⌘ or Ctrl: days, tabs and projects, and none of it while something is typed or a dialog is open.
  p.set_viewport_size({'width':1440,'height':940});p.goto(base);p.locator('#work').wait_for()
  now=lambda js,v:p.wait_for_function(js,arg=v)
  def press(key,js,v=None):p.keyboard.press(key);now(js,v);p.locator('.lock').wait_for(state='detached')
  blur=lambda:p.evaluate("()=>{document.activeElement.blur();getSelection().removeAllRanges()}")
  p.evaluate("()=>{filter='';goView('home')}");click('today');blur()
  nxt,D0=str(date+datetime.timedelta(days=1)),str(date)
  for key,want in ((']',nxt),('[',D0),('Shift+ArrowRight',nxt),('Shift+ArrowLeft',D0)):press(key,'d=>selected===d',want)
  p.locator('#work .cm-content').click();p.keyboard.press('ControlOrMeta+End');was=p.evaluate("$('#work').value")
  p.keyboard.type(']');p.keyboard.press('Shift+ArrowLeft');p.wait_for_timeout(200)
  assert p.evaluate('selected')==D0 and p.evaluate("$('#work').value")==was+']';p.keyboard.press('Backspace');assert p.evaluate("$('#work').value")==was;saved()
  p.evaluate('editProject()');p.locator('#overlay [data-a=close]').first.focus();p.keyboard.press(']');p.keyboard.press('Shift+ArrowDown');p.wait_for_timeout(200)
  assert p.evaluate('[selected,filter]')==[D0,''];p.keyboard.press('Escape')
  p.locator('#side [data-fold]').first.click();blur()
  shown=p.evaluate("$$('#side .projnav').filter(b=>b.offsetParent).map(b=>b.dataset.v)")
  assert 1<len(shown)<len(state()['projects']),shown
  for k in shown:press('Shift+ArrowDown','k=>filter===k',k);blur()
  press('Shift+ArrowUp','k=>filter===k',shown[-2]);blur()
  press('Shift+ArrowRight',"()=>view==='home'");blur()
  # The calendar is the last tab, and an empty day in it stays. The arrows of the number pad are no digits.
  empty=p.evaluate("()=>{const d=offset(selected,40);goDate(d,true);return d}");blur();p.keyboard.press('Shift+ArrowRight');p.evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown',{code:'Numpad4',key:'ArrowLeft',ctrlKey:true,bubbles:true}))");p.wait_for_timeout(200);assert p.evaluate('[view,selected]')==['home',empty];p.evaluate('goDate(dayNow(),true)');blur()
  press('Shift+ArrowLeft',"()=>view==='project'");blur()
  p.locator('#side [data-fold]').first.click()
  p.evaluate("()=>{filter='';goView('home')}")
  # Pane keys preserve explicit settings and editor emphasis; macOS dispatch stays in the page.
  assert p.evaluate("[keyFor('sidebar'),keyFor('readerSide'),inMenu('sidebar'),inMenu('readerSide')]")==['mod B','L',False,False]
  blur();side=p.evaluate("document.body.classList.contains('noSide')")
  p.locator('#work .cm-content').click();p.keyboard.press('ControlOrMeta+b')
  assert p.evaluate("document.body.classList.contains('noSide')")==side
  assert p.evaluate("()=>{const old=prefs.keys;prefs.keys={sidebar:'mod L'};const id=keyed({code:'KeyL',ctrlKey:true});prefs.keys=old;return id}")=='sidebar'
  assert p.evaluate("()=>{const old=prefs.keys;prefs.keys={readerSide:''};const id=keyed({code:'KeyL',ctrlKey:true});prefs.keys=old;return id||''}")==''
  blur()
  print('Keys without modifiers OK')
  # The page of the keys: recording, a key that is taken, one that is refused, none, and back to the usual one.
  p.keyboard.press('Control+/');p.locator('#keyList').wait_for();assert p.evaluate('view')=='keys' and p.locator('.keyBtn').count()==p.evaluate('shortcuts.length')
  button=lambda id:p.locator('.keyBtn[data-key="'+id+'"]')
  def record(id,key):button(id).click();assert button(id).inner_text()=='새 단축키를 누르세요';p.keyboard.press(key);p.locator('.lock').wait_for(state='detached')
  keys=lambda:p.evaluate('prefs.keys||{}')
  record('today','j');now("()=>prefs.keys?.today==='J'",None);assert keys()=={'today':'J'} and 'J' in button('today').get_attribute('aria-label') and '오늘' in p.locator('#keySays').inner_text()
  shot('keys-changed')
  record('sel:box','j');assert '‘오늘’' in p.locator('.keyNote').inner_text() and keys()=={'today':'J'};shot('keys-clash')
  p.locator('[data-give]').click();now("()=>prefs.keys['sel:box']==='J'",None);assert keys()=={'today':'','sel:box':'J'}
  for key in ('Control+c','Tab','Enter','F5','Control+w','ArrowDown'):
   record('save',key);assert p.locator('.keyNote').count()==1 and button('save').inner_text()=='새 단축키를 누르세요' and p.locator('#keySays').inner_text(),key
   if key=='Control+c':shot('keys-refused')
   p.keyboard.press('Escape');assert button('save').inner_text()!='새 단축키를 누르세요'
  assert 'save' not in keys()
  record('prev','Backspace');now("()=>prefs.keys.prev===''",None);assert button('prev').inner_text()=='없음'
  p.locator('.keyBack[data-key="today"]').click();now("()=>!('today' in prefs.keys)",None)
  # By the keyboard alone, and by the key's place when Hangul gives another letter.
  button('today').focus();p.keyboard.press('Enter');assert button('today').inner_text()=='새 단축키를 누르세요'
  button('today').dispatch_event('keydown',{'code':'KeyK','key':'ㅏ','shiftKey':True,'bubbles':True});now("()=>prefs.keys.today==='shift K'",None)
  assert p.evaluate("document.activeElement.dataset.key")=='today'
  record('search','Control+j');now("()=>prefs.keys.search==='mod J'",None);assert p.locator('.searchbar kbd').text_content()==p.evaluate("keyText('search')")
  # What the macOS window is told for its menu: the chosen keys with ⌘, nothing for the others, nothing while recording.
  told=p.evaluate("()=>{window.webkit={messageHandlers:{keys:{postMessage:m=>window.told=m}}};tellMenu();return window.told}")
  assert told['today']=='' and told['dayby:-1']=='mod alt \uf702' and told['todos']=='mod shift t' and told['zoomIn']=='mod +' and 'search' not in told and 'prev' not in told,told
  assert set(p.evaluate("()=>{tellMenu(true);const v=Object.values(window.told);delete window.webkit;return v}"))=={''}
  # Recording ends when the focus goes elsewhere.
  button('save').click();p.locator('.keyHead .hint').click();assert button('save').inner_text()!='새 단축키를 누르세요'
  chosen=keys()
  process.terminate();process.wait()
  process=subprocess.Popen([binary,'--no-open'],stdout=subprocess.PIPE,env=env);atexit.register(process.terminate)
  base=process.stdout.readline().decode().strip()
  p.goto(base);p.locator('#work').wait_for();assert keys()==chosen
  click('day',nxt,'.cal ');blur();press('Shift+K','d=>selected===d',D0)
  p.keyboard.press('Control+k');p.wait_for_timeout(300);assert p.locator('#search').count()==0
  p.keyboard.press('Control+j');p.locator('#search').wait_for();p.keyboard.press('Escape')
  p.keyboard.press('Control+/');p.locator('#keysReset').click();now("()=>!prefs.keys",None);assert p.locator('#keysReset').is_disabled() and p.locator('.keyBack').count()==0
  p.keyboard.press('Control+k');p.locator('#search').wait_for();p.keyboard.press('Escape')
  for width,height in ((1440,900),(760,900)):
   p.set_viewport_size({'width':width,'height':height});assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'),width;shot('keys-%d'%width)
  p.set_viewport_size({'width':1440,'height':940});p.evaluate("goView('home')")
  assert not errors,errors
  print('Shortcuts OK')
  if sys.platform!='win32':
   # Moving the journal folder and iCloud Drive, on a computer of its own: DAYFOLIO_HOME would forbid moving.
   user=(home/'user').resolve()
   cloud=user/'Library/Mobile Documents/com~apple~CloudDocs'
   cloud.mkdir(parents=True);(user/'Dropbox').mkdir();(user/'disk').mkdir();(user/'disk/other').write_text('x')
   own={k:v for k,v in env.items() if k!='DAYFOLIO_HOME'}
   own.update(HOME=str(user),XDG_CONFIG_HOME=str(user/'.config'))
   second=subprocess.Popen([binary,'--no-open'],stdout=subprocess.PIPE,env=own)
   atexit.register(second.terminate)
   default=user/('Library/Application Support' if sys.platform=='darwin' else '.config')/'Dayfolio'
   p.set_viewport_size({'width':1440,'height':940})
   p.goto(second.stdout.readline().decode().strip())
   # The system's folder chooser cannot be driven, so the window is told that there is none.
   p.route('**/api/folder*',lambda r:r.fulfill(json={'typed':True}) if r.request.post_data_json['op']=='choose' else r.continue_())
   p.fill('#work .cm-content','옮겨 갈 글');saved()
   load_files('#files',{'move.txt':b'moved attachment'})
   click('view','backup','#side ')
   if sys.platform=='darwin':
    shot('sync-off')
    click('syncCloud');exists('보관된 사본')
    assert list((cloud/'Dayfolio').glob('*/*/projects'))
    shot('sync-icloud')
    p.set_viewport_size({'width':756,'height':860});shot('sync-icloud-756');p.set_viewport_size({'width':1440,'height':940})
   click('view','general','#side ');click('moveroot');p.fill('#movePath',str(user/'Dropbox'));click('moveCheck');exists('동기화하는 폴더에는')
   p.fill('#movePath',str(user/'disk'));click('moveCheck');exists(str(user/'disk/Dayfolio'))
   shot('move')
   p.set_viewport_size({'width':756,'height':860});shot('move-756');p.set_viewport_size({'width':1440,'height':940})
   with p.expect_navigation(timeout=30000):p.locator('[data-a=moveGo]').click()
   p.locator('#work').wait_for()
   assert p.locator('#work').evaluate('e=>e.value')=='옮겨 갈 글'
   assert json.loads((default/'location.json').read_text())=={'Folder':str(user/'disk/Dayfolio')}
   assert not (default/'journal.json').exists() and (user/'disk/Dayfolio/journal.json').exists() and (user/'disk/other').read_text()=='x'
   click('view','general','#side ');exists(str(user/'disk/Dayfolio'));shot('moved')
   p.set_viewport_size({'width':756,'height':860});shot('moved-756')
   # A tool registered before the move writes into the new folder.
   out=subprocess.check_output([binary,'mcp'],input=(json.dumps(messages[-1])+'\n').encode(),env=own)
   assert not json.loads(out)['result']['isError'] and list((user/'disk/Dayfolio/inbox').glob('*.json'))
   assert not errors,errors
   second.terminate();second.wait()
   print('Journal folder move'+(', iCloud Drive' if sys.platform=='darwin' else '')+' OK')
 except:
  print('ERRORS',errors,p.locator('body').inner_text()[-1300:])
  shot('failed')
  raise
 finally:
  b.close()
  process.terminate()
  process.wait()
