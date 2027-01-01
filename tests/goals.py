"""Period checklists and meeting days in a fresh journal. Run after building the app."""
from pathlib import Path
import os,sys,tempfile,subprocess,json
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parent.parent
binary=Path(os.environ.get('DAYFOLIO_BIN',str(root/'Dayfolio'))).resolve()
e=os.environ.get('DAYFOLIO_SHOTS')
engine='webkit' if os.environ.get('BROWSER_ENGINE')=='webkit' else 'chromium'
with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
 proc=subprocess.Popen([str(binary),'--no-open'],env={**os.environ,'DAYFOLIO_HOME':tmp,'HTTPS_PROXY':'http://127.0.0.1:9','NO_PROXY':'localhost,127.0.0.1'},stdout=subprocess.PIPE)
 try:
  b=pw.webkit.launch() if engine=='webkit' else pw.chromium.launch(**({'executable_path':os.environ['CHROMIUM']} if os.environ.get('CHROMIUM') else {}))
  p=b.new_page(viewport={'width':1200,'height':900},locale='ko-KR');p.set_default_timeout(5000);errors=[];p.on('pageerror',lambda err:errors.append(str(err)))
  p.goto(proc.stdout.readline().decode().strip(),timeout=16000);p.locator('.goalHead').wait_for()
  l=p.locator
  assert l('.dow').all_text_contents()==list('일월화수목금토')
  assert l('#meetingDay').input_value()=='4'
  p.evaluate("()=>{selected='2027-01-01';month='2027-01';resetDraft();render()}")
  tabs=l('[data-goal-tab]');add=l('.goalHead [data-goal-add]');box=l('.goalAdd input')
  def add_goal(text):
   add.click();box.fill(text);box.press('Enter');l('.goalText',has_text=text).wait_for()
  add_goal('주간 연구 정리')
  tabs.last.click();add_goal('월간 발표 준비')
  add.click();box.fill('작성 중인 월간 목표')
  tabs.first.click();l('.goalRow input').click();l('.goalRow.done input:checked').wait_for()
  tabs.last.click();assert box.input_value()=='작성 중인 월간 목표'
  l('#meetingDay').select_option('2');p.wait_for_timeout(250)
  assert l('#meetingDay').input_value()=='2' and box.input_value()=='작성 중인 월간 목표'
  box.press('Escape');assert not box.is_visible()
  l('[data-goal-fold]').click();assert not l('.goalList').is_visible()
  tabs.first.click();l('.goalRow.done').wait_for()
  p.reload();l('.goalHead').wait_for()
  p.evaluate("()=>{selected='2027-01-01';month='2027-01';resetDraft();render()}")
  l('.goalRow.done').wait_for();assert l('#meetingDay').input_value()=='2'
  assert p.evaluate('Object.keys(state.entries).length')==0
  p.evaluate("()=>{selected='2026-12-31';month='2026-12';resetDraft();render()}")
  assert l('.goalText').all_text_contents()==['주간 연구 정리']
  p.evaluate("()=>{selected='2027-01-04';month='2027-01';resetDraft();render()}")
  assert not l('.goalRow').count();tabs.last.click()
  assert l('.goalText').all_text_contents()==['월간 발표 준비']
  l('.goalText').click();l('#goalEdit').fill('수정한 발표 준비');l('#goalSave').click();l('.goalText',has_text='수정한 발표 준비').wait_for()
  l('.goalRow').hover();l('[data-goal-delete]').click();l('#goalSave').click();l('.modal').wait_for(state='detached');assert l('.goalText').count()==0
  # Completing the last task removes its checkbox. Verify the saved day after the row disappears.
  p.evaluate('''async()=>{const d='2027-01-03',base=normalize(entry(d));state=(await api('save',{date:d,base,entry:{...base,tasks:[{text:'관측 일정 확인',done:false}]}})).state;refreshCalendar()}''')
  l('.recentWork .todo button').click();l('#work').wait_for()
  assert p.evaluate('selected')=='2027-01-03'
  l('.cal [data-v="2027-01-04"]').click()
  l('.recentWork .todo input').click()
  l('.recentWork .todo').wait_for(state='detached');l('.recentWork .entryLine').first.wait_for()
  assert p.evaluate("entry('2027-01-03').tasks[0].done && !entry('2027-01-04')")
  assert json.loads((Path(tmp)/'journal.json').read_text(encoding='utf-8'))['entries']['2027-01-03']['tasks'][0]['done']
  # Save failure retains input.
  p.route('**/api/goals*',lambda route:route.fulfill(status=500,content_type='application/json',body=json.dumps({'error':'임시 저장 실패'})))
  add.click();l('.goalAdd input').first.fill('실패해도 남길 입력');l('.goalAdd input').first.press('Enter');l('.toast.err').wait_for();assert l('.goalAdd input').first.input_value()=='실패해도 남길 입력' and l('.goalAdd input').first.is_enabled()
  p.unroute('**/api/goals*');l('.goalAdd input').first.press('Enter');l('.goalText',has_text='실패해도 남길 입력').wait_for()
  p.locator('.toast').evaluate_all('xs=>xs.forEach(x=>x.remove())')
  for w,h in [(1200,1078),(1440,900),(1920,1080),(375,812)]:
   p.set_viewport_size({'width':w,'height':h});p.wait_for_timeout(150)
   assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'),(w,h)
   assert p.evaluate("()=>{const a=$('.cal');return a.clientHeight>=a.scrollHeight-1}"),(w,h)
   if e:p.screenshot(path=str(Path(e)/f'goals-{engine}-{w}.png'),full_page=True)
  # Stress the low rows with multiple projects and a two-digit attachment count.
  p.evaluate("""()=>{
    selected='2027-01-01';month='2027-01';
    const day={work:'관측 결과를 비교하고 다음 연구 계획을 검토했다.',projects:taggable().map(p=>p.id).slice(0,4),files:Array.from({length:12},(_,i)=>({id:'example'+i,name:'자료.pdf',kind:'paper',size:30}))};
    state.entries={[selected]:normalize(day),'2026-12-31':normalize({work:'회의 기록'})};
    resetDraft();render();
  }""")
  for w,h in [(1180,775),(1200,1078),(1440,870),(1800,1078),(900,780),(640,775),(375,800)]:
   p.set_viewport_size({'width':w,'height':h})
   p.evaluate("async()=>{await new Promise(requestAnimationFrame);await Promise.allSettled(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished))}")
   metrics=p.evaluate("""()=>{
     const c=$('.cal .chosen'),r=c.getBoundingClientRect(),marks=c.querySelector('.marks'),paper=c.querySelector('.paperCount'),
       drawn=[...marks.querySelectorAll('.dot,.paperCount')].filter(x=>x.offsetWidth).map(x=>x.getBoundingClientRect());
     const dotSpace=drawn.every(x=>x.bottom<=r.bottom-1&&x.left>=r.left&&x.right<=r.right);
     const fits=paper.offsetWidth ? paper.getBoundingClientRect().bottom<=r.bottom-3.5&&marks.scrollHeight<=marks.clientHeight+1 :
       !c.querySelector('.snip').offsetHeight && (c.querySelector('.ring').offsetWidth>31 || marks.getBoundingClientRect().top>=c.querySelector('.ring').getBoundingClientRect().bottom+1);
     return [drawn.length>0,dotSpace,fits,$('.recentWork').offsetHeight>0,document.documentElement.scrollWidth<=innerWidth]
   }""")
   assert all(metrics),(w,h,metrics)
  assert not errors,errors
  print('PASS goals UI',engine);b.close()
 finally:proc.terminate();proc.wait(timeout=8)
