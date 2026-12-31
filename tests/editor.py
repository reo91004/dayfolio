"""The Markdown text box, what reports make of its text, the to-dos that are left, and the buttons that change the page's size."""
import os,subprocess,sys,tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
with tempfile.TemporaryDirectory() as tmp,sync_playwright() as api:
  app=subprocess.Popen([os.environ['DAYFOLIO_BIN'],'--no-open'],env={**os.environ,'DAYFOLIO_HOME':str(Path(tmp)/'data')},stdout=subprocess.PIPE)
  try:
    browser=api.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--no-zygote','--disable-dev-shm-usage'])
    p=browser.new_page(viewport=dict(width=1280,height=900),locale='ko-KR');p.set_default_timeout(16000)
    errors=[];p.on('pageerror',lambda e:errors.append(str(e)))
    # Stands in for the app's own window, which changes the size of its page.
    p.add_init_script('window.sizes=[];window.webkit={messageHandlers:{zoom:{postMessage:v=>sizes.push(v)}}}')
    p.goto(app.stdout.readline().decode().strip());box=p.locator('#work .cm-content');box.wait_for();k=p.keyboard;mod='ControlOrMeta+'
    def text(want):
      got=p.evaluate("$('#work').value");assert got==want,(sys._getframe(1).f_lineno,got,want)
    def start(s=''):
      p.evaluate("s=>{const e=$('#work');e.value=s;e.dispatchEvent(new Event('input',{bubbles:true}))}",s);box.click();k.press(mod+'End')
    def keys(*ks):
      for x in ks:k.press(x)
    def until(js):
      for _ in range(100):
        if p.evaluate(js):return
        p.wait_for_timeout(100)
      raise AssertionError(js)
    shown=lambda:box.inner_text().split('\n')
    def looks(*want):
      for _ in range(40): # what a click shows comes a moment after it
        if shown()[:len(want)]==list(want):return
        p.wait_for_timeout(50)
      raise AssertionError((sys._getframe(1).f_lineno,shown(),want))

    # Lists go on with Enter and end with a second one. The marks are not shown, and Backspace takes them away.
    start();k.type('## 정리');keys('Enter');k.type('- 첫째');keys('Enter');k.type('둘째');keys('Enter','Tab');k.type('안쪽');keys('Enter','Enter','Enter');k.type('끝')
    text('## 정리\n- 첫째\n- 둘째\n  - 안쪽\n끝');assert shown()[0]=='정리',shown()
    start('# 제목');keys('Home');k.type('새 ');text('# 새 제목');keys('Home','Backspace','Backspace');text('새 제목')
    # As in Obsidian, the marks of a heading and a quote show with their line and those around words with the words.
    start('## 제목\n> 인용\n가 **굵게**\n끝');looks('제목','인용','가 굵게','끝')
    keys('ArrowUp','End');looks('제목','인용','가 **굵게**','끝')
    keys('Home','ArrowUp');looks('제목','> 인용','가 굵게','끝')
    keys('ArrowUp');k.type('새 ');looks('## 새 제목','인용')
    # The keys lead on into them: the second Home goes before them, and a letter more makes another heading.
    keys('Home','Home');k.type('#');text('### 새 제목\n> 인용\n가 **굵게**\n끝')
    # The dot and the box of an item stay until the cursor goes left of its text. Coming from another line it does not.
    start('- 하나\n  - [ ] 둘');keys('Home');looks('하나','둘')
    keys('ArrowLeft');looks('하나','- [ ] 둘')
    keys('ArrowLeft');k.type('!');text('- 하나!\n  - [ ] 둘')
    keys('ArrowDown','End','Home','Backspace');text('- 하나!\n둘');start('> - 하나');keys('Home','Backspace');text('> 하나')
    # Chosen marks go without the rest, and a selection that began inside them ends there again.
    start('가\n- [ ] 할 일');keys('End','Home','ArrowLeft','ArrowRight','ArrowRight',*['Shift+ArrowRight']*4,'Backspace');text('가\n- 할 일')
    start('## 제목');keys('Home','ArrowLeft','ArrowLeft','Shift+End','ArrowLeft');k.type('#');text('### 제목')
    # In an item a heading keeps its marks before the text, too.
    start('가\n- ## 제목');keys('ArrowUp','End','ArrowRight');k.type('새 ');text('가\n- ## 새 제목')
    # The dot can be clicked: from another line it leads to the text, from its own line into the mark.
    start('- 하나\n끝');looks('하나','끝');p.locator('#work .mdSign').click();p.wait_for_timeout(450);k.type('새 ');text('- 새 하나\n끝');p.locator('#work .mdSign').click();looks('- 새 하나','끝')
    # A mouse that moves a little on the dot does not take that for a second click.
    start('- 하나\n끝');looks('하나','끝');at=p.evaluate("(r=>[r.left+4,r.top+r.height/2])(document.querySelector('#work .mdSign').getBoundingClientRect())")
    p.mouse.move(*at);p.mouse.down();p.mouse.move(at[0]+1,at[1]);p.mouse.up();k.type('새 ');text('- 새 하나\n끝')
    # They do not come up under a pressed mouse, where they would move the words.
    start('## 제목 하나\n끝');looks('제목 하나','끝');at=p.evaluate("(()=>{const v=$('#work').view,c=v.coordsAtPos(4);return [c.left+4,(c.top+c.bottom)/2]})()")
    p.mouse.move(*at);p.mouse.down();p.mouse.move(at[0]+1,at[1]);p.wait_for_timeout(50);assert shown()[0]=='제목 하나',shown()
    p.mouse.up();until("$('#work .cm-line').innerText==='## 제목 하나'");sel=p.evaluate("(m=>[m.anchor,m.head])($('#work').view.state.selection.main)");assert sel==[4,4],sel
    start();k.type('[] 할 일');keys('Enter');k.type('다음');text('- [ ] 할 일\n- [ ] 다음')
    p.locator('#work .mdMark input').first.click();text('- [x] 할 일\n- [ ] 다음')
    start();k.type('```py');keys('Enter');k.type('# 주석');text('```py\n# 주석\n```')
    start('가나');keys(mod+'a',mod+'b');text('**가나**');keys(mod+'z');text('가나')
    # Code stays what it is: no to-dos in it, and a pasted address takes the place of the chosen words.
    paste="s=>{const d=new DataTransfer();d.setData('text/plain',s);document.activeElement.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))}"
    start('```\n- [ ] 예\n```');keys('ArrowUp','End',mod+'Enter');text('```\n- [ ] 예\n```')
    start('- [ ] `x`');keys(mod+'Enter');text('- [x] `x`')
    start('```\n- [ ] 예\n```');keys('ArrowUp','End','Shift+Home');p.evaluate(paste,'');text('```\n- [ ] 예\n```')
    p.evaluate(paste,'https://a.test');text('```\nhttps://a.test\n```')
    keys('Shift+Home');k.type('[] 가');text('```\n[] 가\n```')
    start('단어');keys('Shift+Home');p.evaluate(paste,'https://a.test');text('[단어](https://a.test)')
    # A box that the page took away and put back goes on with its text.
    p.evaluate("()=>{const e=$('#work'),at=e.nextSibling,up=e.parentNode;e.remove();up.insertBefore(e,at)}");box.click();keys(mod+'End');k.type(' 끝');text('[단어](https://a.test) 끝');assert p.locator('#work .cm-editor').count()==1
    # A link opens beside the journal once the cursor is elsewhere.
    start('[단어](https://a.test)\n끝');p.evaluate("window.open=u=>window.opened=u");p.locator('#work .mdA').click();assert p.evaluate('opened')=='https://a.test'
    # What only looks like a mark stays as it was typed.
    start('#태그 2*3*4 __init__.py\n---\n');assert shown()[0]=='#태그 2*3*4 __init__.py',shown()
    # Marks beside a Hangul syllable hide only when it is done: the input method of macOS counts the letters before it.
    start('**굵게**')
    for old,new in (('','ㄹ'),('ㄹ','르'),('르','를')):
      if old:keys('Shift+ArrowLeft')
      p.evaluate("s=>document.execCommand('insertText',false,s)",new)
      if not old:assert shown()==['**굵게**ㄹ'],shown()
    text('**굵게**를');k.type(' ');assert shown()==['굵게를 '] or shown()==['굵게를\xa0'],shown()
    # An input method that says when it composes.
    ime=p.context.new_cdp_session(p)
    for before in ('','- ','## ','**굵게**'):
      start(before)
      for word in ('ㅎㅏ','ㄱㅡ'):
        word={'ㅎㅏ':('ㅎ','하','한'),'ㄱㅡ':('ㄱ','그','글')}[word]
        for s in word:ime.send('Input.imeSetComposition',{'text':s,'selectionStart':1,'selectionEnd':1})
        ime.send('Input.insertText',{'text':word[-1]})
      text(before+'한글')

    # Reading. Nothing in a text becomes HTML of its own.
    for source,want in (('**굵게(bold)**를','<p><b>굵게(bold)</b>를</p>'),('*p<0.05, **p<0.01','<p>*p&lt;0.05, **p&lt;0.01</p>'),
      ('<img src=x onerror=alert(1)> [a](javascript:alert(1))','<p>&lt;img src=x onerror=alert(1)&gt; [a](javascript:alert(1))</p>'),
      ('- [x] 끝\n\n1. 하나','<ul><li class="todo"><p><input type="checkbox" disabled checked>끝</p></li></ul><div class="gap"></div><ol start="1" style="--start:0"><li><p>하나</p></li></ol>')):
      got=p.evaluate('s=>md(s)',source);assert got==want,got

    # The text of an item starts at the same place after a dot, a box and a number, here and there.
    items='- 가\n- [ ] 나\n\n1. 다\n> - 라\n> - [ ] 마'
    start(items);p.locator('#learn .cm-content').click();until("!$('#work .mdSyntax')")
    p.evaluate('s=>{const d=document.createElement("div");d.className="md";d.id="readItems";d.innerHTML=md(s);$("#work").after(d)}',items)
    for root,rows in (('#work','.cm-line'),('#readItems','li')):
      at=p.evaluate('''([root,rows])=>[...document.querySelectorAll(`${root} ${rows}`)].filter(r=>/[가-마]/.test(r.textContent)).map(r=>{const w=document.createTreeWalker(r,NodeFilter.SHOW_TEXT);
        let n;while(!/[가-마]/.test((n=w.nextNode()).data));const g=document.createRange(),i=n.data.search(/[가-마]/);g.setStart(n,i);g.setEnd(n,i+1);return g.getBoundingClientRect().left-document.querySelector(root).getBoundingClientRect().left})''',[root,rows])
      assert len(at)==5 and max(at[:3])-min(at[:3])<1 and abs(at[3]-at[4])<1 and at[3]>at[0]+10,(root,at)
    p.evaluate('$("#readItems").remove()')

    # Titles of the day rank below those of the report, and code stays as it is.
    start('# 큰 제목\n- [x] 끝낸 일\n```\n# 주석\n```\n| 시드 |\n|---|\n| 7 |')
    until('saved===version')
    day=p.evaluate('dailyText(selected)');assert '\n### 큰 제목\n' in day and '\n# 주석\n' in day,day
    week=p.evaluate("weeklyText([selected])");d=p.evaluate("selected.slice(5).replace('-','.')")
    assert f'- {d}  큰 제목\n- [x] {d}  끝낸 일\n  ```\n  # 주석\n  ```\n  | 시드 |' in week,week
    # A day of only a table keeps its date. Tables and code are told as the editor tells them, whatever the line breaks.
    start('A | B\n---|---\n1 | 2\n~~~\n```\n# 주석\n~~~');until('saved===version')
    week=p.evaluate("weeklyText([selected])");assert f'- {d}\n  A | B\n  ---|---\n  1 | 2\n  ~~~\n  ```\n  # 주석\n  ~~~' in week,week
    assert p.evaluate("eachLine('a\\u2028b\\r\\nc',(l)=>'<'+l+'>').join('')")=='<a><b><c>'
    start('# 큰 제목\n\n| 시드 |\n|---|\n| 7 |');until('saved===version')
    p.evaluate("window.print=()=>{};printReport('# 보고서\\n\\n'+dailyText(selected,2))")
    assert p.locator('#printing h1').count()==1 and p.locator('#printing h4').text_content()=='큰 제목' and p.locator('#printing td').text_content().strip()=='7'

    # What is left to do on all days, also from the check boxes in the texts, but not from code.
    other=p.evaluate("offset(selected,-3)");day=p.evaluate('selected')
    p.evaluate("async d=>{state=(await api('save',{date:d,entry:{work:'글\\n- [ ] 본문 **일**\\n- [x] 끝\\n```\\n- [ ] 코드\\n```\\n1. [ ] 둘째',tasks:[{text:'끝낸 것',done:true},{text:'목록 일'}]},base:{}})).state}",other)
    start('- [ ] 오늘 글');p.locator('.taskinput .cm-content').click();k.type('오늘 일');until("saved===version&&$('#todoBtn b')?.innerText==='5'")
    p.click('#todoBtn');assert p.locator('.todos .todo button').all_inner_texts()==['오늘 글','오늘 일','본문 일','둘째','목록 일'] and p.locator('.todos h3 span').all_inner_texts()==['오늘','3일 전'],p.locator('.todos').inner_text()
    if os.getenv('SHOTS'):p.screenshot(path=os.environ['SHOTS']+'/todos.png')
    done=lambda name:(p.locator('.todos .todo',has_text=name).locator('input').click(),p.locator('.lock').wait_for(state='detached'))
    for name in ('오늘 글','오늘 일','본문 일','둘째','목록 일'):done(name)
    assert p.locator('#todoBtn b').count()==0 and p.evaluate('d=>state.entries[d]',other)['work']=='글\n- [x] 본문 **일**\n- [x] 끝\n```\n- [ ] 코드\n```\n1. [x] 둘째'
    assert all(t['done'] for d in (day,other) for t in p.evaluate('d=>state.entries[d].tasks',d)) and p.evaluate('d=>state.entries[d].work',day)=='- [x] 오늘 글'
    done('둘째');assert p.inner_text('#todoBtn b')=='1' and p.locator('.modal.todos h2').text_content()=='남은 할 일 1개' # a slip is taken back at once
    p.keyboard.press('Escape')
    # Another window wrote before two to-dos meanwhile. The first save brings its text, so the menu tells the new places.
    third=p.evaluate("offset(selected,-5)");save="async([d,work])=>{const v=normalize(entry(d)),r=await api('save',{date:d,entry:{...v,work},base:v});return r.state}"
    p.evaluate(f"async a=>{{state=await({save})(a);countTodos()}}",[third,'- [ ] >= 95% 확인\n- [ ] 1. 실험']);p.click('#todoBtn')
    assert p.locator('.todos .todo button').all_inner_texts()==['둘째','>= 95% 확인','1. 실험']
    p.evaluate(save,[third,'새 첫 줄\n- [ ] >= 95% 확인\n- [ ] 1. 실험']);p.evaluate(save,[other,'첫 줄\n'+p.evaluate('d=>state.entries[d].work',other)])
    done('둘째');done('1. 실험');assert p.locator('.todos .todo').count()==2
    now=p.evaluate('d=>[state.entries[d].work,state.entries[selected].work]',third);assert now[0]=='새 첫 줄\n- [ ] >= 95% 확인\n- [x] 1. 실험',now
    assert p.evaluate('d=>state.entries[d].work',other).startswith('첫 줄\n글\n- [x] 본문') and p.evaluate('d=>state.entries[d].work',other).endswith('1. [x] 둘째')
    # Only what the text box shows as a check box counts.
    assert p.evaluate("mdTodos('글\\n    - [ ] 글의 일부\\n> - [ ] 인용\\n- [ ] ')")==[{'at':p.evaluate("'글\\n    - [ ] 글의 일부\\n> - ['.length"),'text':'인용'}]
    p.keyboard.press('Escape');p.evaluate(f"async([d,w])=>{{state=await({save})([d,w]);countTodos()}}",[other,p.evaluate('d=>state.entries[d].work',other).replace('[x] 둘째','[ ] 둘째')]);p.click('#todoBtn')
    p.locator('.todos .todo button',has_text='둘째').click();assert p.evaluate('selected')==other and p.locator('#overlay .modal').count()==0

    # Whatever takes longer than a moment shows that the app is still at it.
    seen=p.evaluate("()=>{const at=(ms)=>new Promise(r=>setTimeout(()=>r(getComputedStyle($('.lock .spinner')).opacity),ms));run(()=>new Promise(r=>setTimeout(r,900)));return Promise.all([at(100),at(700)])}")
    assert seen==['0','1'],seen
    if os.getenv('SHOTS'):p.screenshot(path=os.environ['SHOTS']+'/wait.png')
    p.locator('.lock').wait_for(state='detached')

    # The size of the page: the buttons and the keys, kept for the next start.
    p.click('[data-zoom="1"]');p.click('[data-zoom="1"]');p.click('[data-zoom="-1"]');assert p.evaluate('sizes')==[1.1,1.2,1.1] and p.inner_text('.zoomNow')=='110%'
    if p.evaluate("app.os!=='darwin'"):keys('Control+=','Control+0','Control+-');assert p.evaluate('sizes.slice(3)')==[1.2,1,.9];keys('Control+0','Control+=')
    # Closing at once keeps the size, too.
    p.evaluate('readyToClose()');p.reload();box.wait_for();until('sizes.length');assert p.evaluate('sizes')==[1.1] and p.inner_text('.zoomNow')=='110%'
    p.click('.zoomNow');assert p.evaluate('sizes')==[1.1,1]

    # A new version is told where it was looked for, and not a second time above the page.
    p.evaluate("()=>{const old=api;api=async(k,...x)=>k==='update'?{available:true,latest:'9.9.9',version:app.version,page:'https://a.test'}:old(k,...x)}")
    p.set_viewport_size(dict(width=700,height=420));p.evaluate("view='general';render()");p.click('[data-a=checkUpdate]');new=p.locator('#main [data-a=applyUpdate]');new.wait_for()
    assert p.evaluate("(r=>r.top>=0&&r.bottom<=innerHeight)($('#main [data-a=applyUpdate]').getBoundingClientRect())") and not p.locator('#updateBar').is_visible() and '9.9.9' in p.locator('#main').inner_text()
    if os.getenv('SHOTS'):p.screenshot(path=os.environ['SHOTS']+'/update.png')
    # One that was taken back is not offered any more.
    p.evaluate("()=>{const old=api;api=async(k,...x)=>k==='update'?{available:false,version:app.version}:old(k,...x)}");new.click();p.locator('#main [data-a=checkUpdate]').wait_for();assert new.count()==0
    assert not errors,errors
  finally:app.terminate()
print('Markdown text box, report text, to-dos left, page size OK')
