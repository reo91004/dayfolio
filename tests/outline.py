"""The own table of contents of a project: its text box, its window, the tab beside a paper, and what the paper gives it."""
import os,subprocess,sys,tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

shown=b'BT /F 14 Tf 60 760 Td (2.1 Learning with Errors) Tj 0 -24 Td (Given many noisy equations, recover the secret.) Tj ET'
paper=b'''%%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R 3 0 R]/Count 2/MediaBox[0 0 595 842]>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>endobj
4 0 obj<</Length %d>>stream
%s
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
'''%(len(shown),shown)
webkit=os.environ.get('BROWSER_ENGINE')=='webkit'
with tempfile.TemporaryDirectory() as tmp,sync_playwright() as api:
  tmp=Path(tmp);app=subprocess.Popen([os.environ['DAYFOLIO_BIN'],'--no-open'],env={**os.environ,'DAYFOLIO_HOME':str(tmp/'data')},stdout=subprocess.PIPE)
  try:
    browser=api.webkit.launch() if webkit else api.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--no-zygote','--disable-dev-shm-usage'])
    c=browser.new_context(viewport=dict(width=1360,height=860),locale='ko-KR');p=c.new_page();p.set_default_timeout(16000)
    errors=[];c.on('weberror',lambda e:errors.append(str(e.error)))
    p.goto(app.stdout.readline().decode().strip());p.locator('#work .cm-content').wait_for()
    def shot(page,name):
      if os.getenv('SHOTS'):page.wait_for_timeout(200);page.screenshot(path=os.environ['SHOTS']+f'/{name}.png')
    def until(js,page=p):
      for _ in range(100):
        if page.evaluate(js):return
        page.wait_for_timeout(100)
      raise AssertionError((sys._getframe(1).f_lineno,js))

    # --- the text box. Its marks are Markdown and are not seen, so no key may lead into them.
    p.evaluate("()=>{const e=document.createElement('md-text');e.id='out';e.setAttribute('outline','');e.style.cssText='position:fixed;inset:20px;z-index:99;background:#fff';document.body.append(e)}")
    k=p.keyboard;link='[p.3](#pdf-0123456789ab-3)'
    def text(want):
      got=p.evaluate("$('#out').value");assert got==want,(sys._getframe(1).f_lineno,got,want)
    def start(s,at=None):p.evaluate("([s,at])=>{const e=$('#out');e.value=s;e.view.focus();e.view.dispatch({selection:{anchor:at??s.length}})}",[s,at])
    def keys(*ks):
      for x in ks:k.press(x)
    def paste(s):p.evaluate("s=>{const d=new DataTransfer();d.setData('text/plain',s);document.activeElement.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))}",s)
    # Enter goes on at the same level, below a topic one further in, and in an empty line one level out. Tab moves a line.
    start('');k.type('주제');keys('Enter');k.type('하나');keys('Enter');k.type('둘');keys('Enter','Tab');k.type('안');keys('Enter','Tab');k.type('더');text('# 주제\n1. 하나\n1. 둘\n   1. 안\n      - 더')
    keys('Tab');text('# 주제\n1. 하나\n1. 둘\n   1. 안\n      - 더');keys('Enter','Enter','Enter','Enter');text('# 주제\n1. 하나\n1. 둘\n   1. 안\n      - 더\n# ')
    assert p.evaluate("$$('#out .outNumber').map(e=>e.innerText)")==['1.','2.','1)','–'],p.evaluate("$$('#out .outNumber').map(e=>e.innerText)")
    # Before the words Backspace makes it one level higher and a topic a part of the line above, and undo brings all back.
    start('# 주제\n1. 하나\n   1. 안',7);keys('Home');k.type('X');keys('Home','Backspace');text('# 주제\n# X하나\n1. 안');keys('Backspace');text('# 주제X하나\n1. 안');keys('ControlOrMeta+z','ControlOrMeta+z');text('# 주제\n1. X하나\n   1. 안')
    # The page of a line stays at its end, whatever is written or split before it.
    start('# 주제\n1. 하나 '+link);keys('End');k.type('!');keys('Enter');k.type('새');text('# 주제\n1. 하나! '+link+'\n1. 새')
    keys('ArrowUp','Home','ArrowRight','Enter');text('# 주제\n1. 하 '+link+'\n1. 나!\n1. 새');keys('ArrowLeft');k.type('Z');keys('ArrowRight');k.type('Q');text('# 주제\n1. 하Z '+link+'\n1. Q나!\n1. 새')
    # It goes with all of its words, and not when only other words are put there.
    start('# 주제\n1. 하나 '+link+'\n1. 둘 '+link);keys('Shift+Home');k.type('새');text('# 주제\n1. 하나 '+link+'\n1. 새 '+link);keys('Backspace','Backspace');text('# 주제\n1. 하나 '+link);keys('Shift+Home','Backspace');text('# 주제\n1. ');keys('ControlOrMeta+z');text('# 주제\n1. 하나 '+link)
    keys('ControlOrMeta+a');k.type('다');text('# 다');start('# 주제\n1. 하나 '+link);keys('ControlOrMeta+a');paste('# 가\n1. 나');text('# 가\n1. 나')
    # A line is moved with all that is below it. What is chosen across lines goes without leaving a mark behind.
    start('# 가\n1. 나\n   1. 다\n1. 라',5);keys('Alt+ArrowDown');text('# 가\n1. 라\n1. 나\n   1. 다')
    start('# 가나\n1. 다라',3);keys('Shift+ArrowRight','Shift+ArrowRight','Shift+ArrowRight','Backspace');text('# 가라');keys('ControlOrMeta+a','Backspace');text('# ')
    start('# 가나\n1. 다라',4);keys('Delete');text('# 가나다라')
    # Emphasis: what is chosen, or the whole line, and off again. Its marks are never half deleted.
    start('# 가\n1. 하나 둘');keys('Shift+ArrowLeft','ControlOrMeta+b');text('# 가\n1. 하나 **둘**');keys('ControlOrMeta+b');text('# 가\n1. 하나 둘');keys('ArrowLeft','ControlOrMeta+b');text('# 가\n1. **하나 둘**')
    start('가 **나다**');keys('Backspace');text('# 가 **나**');keys('Backspace');text('# 가 ')
    # Pasted lines keep their levels, and the numbers they were copied with give way to the own ones.
    start('# 가\n1. 하나 둘');paste(' 셋');text('# 가\n1. 하나 둘 셋');paste('넷\n- 다섯\n2.1 Related Work');text('# 가\n1. 하나 둘 셋넷\n1. 다섯\n1. Related Work')
    start('# 가\n1. ');paste('# 나\n1. 다 '+link+'\n   1. 라');text('# 가\n# 나\n1. 다 '+link+'\n   1. 라')
    start('# 가\n1. ');paste('   1. 다 '+link);text('# 가\n   1. 다 '+link)
    # The page of a line stays with it, and those of the pasted lines with them.
    other=link.replace('-3)','-5)').replace('p.3','p.5');start('1. 하나 '+link);keys('ArrowLeft');paste('둘\n1. 셋 '+other);text('1. 하둘 '+link+'\n1. 셋나 '+other)
    start('1. 하나 '+link);keys('Home','Shift+End');paste('둘 '+other+'\n셋');text('1. 둘 '+other+'\n1. 셋')
    # Stars that make nothing stand out are letters.
    for line in ('1. x**2','1. `x**2 + y**2`'):start(line);keys('ControlOrMeta+b');text(line)
    p.evaluate("$('#out').remove()")

    # --- the window
    file=tmp/'격자 입문.pdf';file.write_bytes(paper);p.locator('#side .projnav').nth(1).click();p.locator('#files').set_input_files(str(file));p.locator('#archive a').first.wait_for()
    of=p.evaluate('filter');saved=lambda:p.evaluate("id=>journalDays().flatMap(([d,v])=>v.parts||[]).filter(x=>x.id==='outline-'+id).map(x=>x.text)",of)
    def window(click):
      with c.expect_page() as w:click()
      o=w.value;o.set_default_timeout(16000);o.set_viewport_size(dict(width=460,height=720));o.locator('md-text .cm-content').wait_for();return o
    o=window(lambda:p.locator('[data-a=outline]').click());until("document.activeElement.classList.contains('cm-content')",o);assert saved()==[] and o.title().startswith('목차표 · ')
    # A level can be chosen before there is a word. Until then nothing is kept.
    w=o.keyboard;o.locator('[data-level="1"]').click();until("document.querySelector('[data-level=\"1\"]').matches('.current')",o);assert saved()==[];o.locator('[data-level="0"]').click();w.type('공개키 암호');w.press('Enter');w.type('보안 모델')
    if not webkit:
      ime=c.new_cdp_session(o)
      for s in 'ㄱ가각':ime.send('Input.imeSetComposition',{'text':s,'selectionStart':1,'selectionEnd':1})
      ime.send('Input.insertText',{'text':'각'});w.press('Backspace')
    until('saved===version');assert saved()==['# 공개키 암호\n1. 보안 모델'],saved()
    o.locator('[data-level="2"]').click();assert saved()==['# 공개키 암호\n   1. 보안 모델'];o.locator('[data-level="1"]').click();assert o.locator('[data-level="1"]').get_attribute('aria-pressed')=='true'
    # The keys of the app are there, too, and what they open is in the window of the app.
    w.press('ControlOrMeta+k');p.locator('#search').wait_for();p.locator('#search').fill('보안 모델');p.locator('#found .menuitem').first.wait_for();p.keyboard.press('Escape')

    # --- what a paper gives it, by the button or its key: with the page, and without the number of a heading
    p.locator('#archive a').first.click();p.locator('.textLayer span').nth(1).wait_for();sha=p.evaluate('reader.paper.sha.slice(0,12)');page=f'[p.1](#pdf-{sha}-1)'
    def pick(n):p.evaluate("n=>{const s=$$('.page .textLayer span')[n].firstChild,r=document.createRange();r.selectNodeContents(s);$('.pdfScroll').focus();getSelection().removeAllRanges();getSelection().addRange(r);document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}))}",n);p.locator('.pdfSel').wait_for()
    pick(0);shot(p,'outlinebar');p.locator('.pdfSel .outline').click();pick(1);p.keyboard.press('o')
    first='# 공개키 암호\n1. 보안 모델\n1. Learning with Errors '+page;whole=first+'\n1. Given many noisy equations, recover the secret. '+page;assert saved()==[whole],saved();shot(o,'outline')
    # The tab beside the paper is the same outline. Either follows the other.
    p.locator('[data-beside=outline]').click();side=p.locator('.paperOutline');side.locator('.cm-content').click();p.keyboard.press('ControlOrMeta+End');p.keyboard.type('!');assert o.evaluate("document.querySelector('md-text').value")==whole.replace('secret. ','secret.! ');shot(p,'outlinetab')
    o.locator('md-text .cm-content').click();w.press('ControlOrMeta+End');w.press('Backspace');assert side.locator('md-text').evaluate('e=>e.value')==whole==saved()[0]
    # The page at the end of a line opens the paper there and marks the words.
    p.locator('.pdfPage').fill('2');p.locator('.pdfPage').press('Enter');o.locator('.outSource').first.click();until("$('.pdfPage').value==='1'");p.locator('.page[data-page-number="1"] .pdfMarks .hot').first.wait_for()
    # Undoing goes on after another tab was looked at, and stays within the day that has the outline.
    p.locator('[data-beside=notes]').click();p.locator('[data-beside=outline]').click();side.locator('.cm-content').click();p.keyboard.press('ControlOrMeta+End');p.keyboard.type('?');p.keyboard.press('ControlOrMeta+z');assert saved()==[whole],saved()
    p.evaluate("of=>{const day=normalize({parts:[{id:'outline-'+of,title:'목차표',text:'# 먼저 쓴 목차'}]});others.set('2020-01-01',{now:day,base:day});drawOutline()}",of);o.locator('md-text .cm-content').click();w.press('ControlOrMeta+z')
    assert o.evaluate("document.querySelector('md-text').value")=='# 먼저 쓴 목차' and saved()==[whole,'# 먼저 쓴 목차'];p.evaluate("others.delete('2020-01-01');drawOutline()")
    # Nothing is written while the app has a longer task, and the cursor is there again after it.
    p.evaluate("()=>{run(()=>new Promise(r=>window.taskDone=r))}");until("!!window.taskDone");assert o.evaluate("document.body.inert");w.type('잃을 글');p.evaluate("taskDone()");until("!document.body.inert&&document.activeElement.matches('.cm-content')",o);assert saved()==[whole]
    # Another project has its own.
    o.locator('.outlinePick').click();shot(o,'outlinepick');o.locator('.outlineChoices [data-of]').first.click();w.press('ControlOrMeta+z');assert o.evaluate("document.querySelector('md-text').value")=='';w.type('다른 주제');assert saved()==[whole]
    o.locator('.outlinePick').click();o.locator(f'.outlineChoices [data-of="{of}"]').click();assert o.evaluate("document.querySelector('md-text').value")==whole
    # Closed, its lines go to the end, which is said.
    o.close();until('outlineWindow.closed');p.locator('[data-beside=notes]').click();pick(0);p.keyboard.press('o');p.locator('.toast',has_text='목차표에 넣었습니다').wait_for();assert saved()==[whole+'\n1. Learning with Errors '+page] and side.locator('md-text').evaluate('e=>e.value')==saved()[0]
    o=window(lambda:(p.locator('[data-beside=outline]').click(),side.locator('[data-do=window]').click()));w=o.keyboard;assert o.locator('.outSource').count()==3

    # --- the day on which it was begun names it, and is no day of the journal by it once it is empty. It goes with its page.
    p.locator('.pdfClose').click();p.evaluate("goView('home')");row=p.locator('#dayNotes [data-outline]');assert row.count()==2 and '목차표' in p.locator('.dayFiles').inner_text();shot(p,'outlineday')
    o.locator('md-text .cm-content').click();w.press('ControlOrMeta+a');w.press('Backspace');until("$$('#dayNotes [data-outline]').length===1");assert saved()==[''];w.press('ControlOrMeta+z');until("$$('#dayNotes [data-outline]').length===2");until('saved===version')
    p.reload();p.locator('#work .cm-content').wait_for()
    for _ in range(50):
      if o.is_closed():break
      p.wait_for_timeout(100)
    assert o.is_closed() and len(saved()[0].split('\n'))==5;p.locator('.dayFiles summary').click();o=window(lambda:row.first.click());assert o.locator('.cm-line').count()>0
    # Emptied, it is nothing that the calendar has to know.
    o.locator('md-text .cm-content').click();o.keyboard.press('ControlOrMeta+a');o.keyboard.press('Backspace');until('saved===version');assert saved()==[''];p.reload();p.locator('#work .cm-content').wait_for();assert not errors,errors
    # On another day than today a new one begins today, which has nothing yet. It is that of the project at hand.
    p.evaluate("()=>{state.entries={};others.clear();selected='2020-01-02';draft=normalize({});draftBase=normalize({});outlineOn={of:'all',day:''};filter=taggable()[2].id}");o=window(lambda:p.evaluate("openOutline()"));o.keyboard.type('처음 쓰는 목차',delay=15)
    assert p.evaluate("[outlineNow().id==='outline-'+taggable()[2].id,outlineNow().day===dayNow(),outlineNow().text]")==[True,True,'# 처음 쓰는 목차']
    assert not errors,errors
  finally:app.terminate()
print('Table of contents: text box, window, tab, lines from a paper OK')
