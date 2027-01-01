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
    # Tab updates the visible indent before the next character, even without parent rows.
    p.evaluate("()=>{const e=$('#out');e.classList.add('outlineBox');e.style.setProperty('--indent','24px')}")
    for words in ('', '한글'):
      start('# '+words)
      previous=None
      for level, prefix in enumerate(('# ', '1. ', '   1. ', '      - ')):
        if level:keys('Tab')
        text(prefix+words)
        assert p.evaluate("$('#out .outLine').style.getPropertyValue('--out-depth')")==str(level)
        assert p.evaluate("$('#out').view.state.selection.main.head")==len(prefix+words)
        left=p.evaluate("()=>{const v=$('#out').view;return v.coordsAtPos(v.state.selection.main.head).left}")
        if previous is not None:assert left>previous+12,(level,previous,left)
        previous=left
      k.type('X');text('      - '+words+'X')
      keys('Tab');text(' '*9+words+'X')
      k.type('Y');text(' '*9+words+'XY')
      keys('Tab');k.type('Z');text(' '*11+words+'XYZ')
    p.evaluate("$('#out').classList.remove('outlineBox')")
    # Enter goes on at the same level, below a topic one further in, and in an empty line one level out. Tab moves a line.
    start('');p.evaluate("new Promise(resolve=>requestAnimationFrame(()=>resolve()))");k.type('주제');keys('Enter');k.type('하나');keys('Enter');k.type('둘');keys('Enter','Tab');k.type('안');keys('Enter','Tab');k.type('더');text('# 주제\n1. 하나\n1. 둘\n   1. 안\n      - 더')
    keys('Tab');text('# 주제\n1. 하나\n1. 둘\n   1. 안\n'+' '*9+'더');keys('Shift+Tab');text('# 주제\n1. 하나\n1. 둘\n   1. 안\n      - 더');keys('Enter','Enter','Enter','Enter');text('# 주제\n1. 하나\n1. 둘\n   1. 안\n      - 더\n# ')
    assert p.evaluate("$$('#out .outNumber').map(e=>e.innerText)")==['1.','2.','1)','–'],p.evaluate("$$('#out .outNumber').map(e=>e.innerText)")
    # Plain body lines use the same two spaces as lists, without changing the nine-space body prefix.
    b=' '*9
    start(f'# 제목\n{b}가\n{b}나');keys('Shift+ArrowUp','Shift+Home','Tab');text(f'# 제목\n{b}  가\n{b}  나')
    keys('Shift+Tab');text(f'# 제목\n{b}가\n{b}나')
    start('# 제목\n1. 줄\n   1. 자식',8);keys('ControlOrMeta+]');text('# 제목\n   1. 줄\n      - 자식')
    keys('ControlOrMeta+[');text('# 제목\n1. 줄\n   1. 자식')
    # Backspace takes the number first, leaves children intact, then joins the lines.
    start('# 주제\n1. 하나\n   1. 안',7);keys('Home');k.type('X');keys('Home','Backspace');text('# 주제\n         X하나\n   1. 안');keys('Backspace');text('# 주제X하나\n   1. 안');keys('ControlOrMeta+z','ControlOrMeta+z');text('# 주제\n1. X하나\n   1. 안')
    # The page of a line stays at its end, whatever is written or split before it.
    start('# 주제\n1. 하나 '+link);keys('End');k.type('!');keys('Enter');k.type('새');text('# 주제\n1. 하나! '+link+'\n1. 새')
    keys('ArrowUp','Home','ArrowRight','Enter');text('# 주제\n1. 하 '+link+'\n1. 나!\n1. 새');keys('ArrowLeft');k.type('Z');keys('ArrowRight');k.type('Q');text('# 주제\n1. 하Z '+link+'\n1. Q나!\n1. 새')
    # It goes with all of its words, and not when only other words are put there.
    start('# 주제\n1. 하나 '+link+'\n1. 둘 '+link);keys('Shift+Home');k.type('새');text('# 주제\n1. 하나 '+link+'\n1. 새 '+link);keys('Backspace','Backspace','Backspace');text('# 주제\n1. 하나 '+link);keys('Shift+Home','Backspace');text('# 주제\n1. ');keys('ControlOrMeta+z');text('# 주제\n1. 하나 '+link)
    keys('ControlOrMeta+a');k.type('다');text('# 다');start('# 주제\n1. 하나 '+link);keys('ControlOrMeta+a');paste('# 가\n1. 나');text('# 가\n1. 나')
    # A line is moved with all that is below it. What is chosen across lines goes without leaving a mark behind.
    start('# 가\n1. 나\n   1. 다\n1. 라',5);keys('Alt+ArrowDown');text('# 가\n1. 라\n1. 나\n   1. 다')
    start('# 가나\n1. 다라',3);keys('Shift+ArrowRight','Shift+ArrowRight','Shift+ArrowRight','Backspace');text('# 가라');keys('ControlOrMeta+a','Backspace');text('# ')
    start('# 가나\n1. 다라',4);keys('Delete');text('# 가나다라')
    # Emphasis: what is chosen, or the whole line, and off again. Its marks are never half deleted.
    start('# 가\n1. 하나 둘');keys('Shift+ArrowLeft','ControlOrMeta+b');text('# 가\n1. 하나 **둘**');keys('ControlOrMeta+b');text('# 가\n1. 하나 둘');keys('ArrowLeft','ControlOrMeta+b');text('# 가\n1. **하나 둘**')
    start('가 **나다**');keys('Backspace');text('# 가 **나**');keys('Backspace');text('# 가 ')
    for left,right in [('*','*'),('<font color="#c2311f">','</font>'),('**<font color="#c2311f">','</font>**')]:
      start('1. '+left+'가나'+right);keys('Backspace');text('1. '+left+'가'+right);keys('Backspace');text('1. ')
      start('1. '+left+'가나'+right,3);keys('Delete');text('1. '+left+'나'+right);keys('Delete');text('1. ')
    # Pasted lines keep their levels, and the numbers they were copied with give way to the own ones.
    start('# 가\n1. 하나 둘');paste(' 셋');text('# 가\n1. 하나 둘 셋');paste('넷\n- 다섯\n2.1 Related Work');text('# 가\n1. 하나 둘 셋넷\n1. 다섯\n1. Related Work')
    start('# 가\n1. ');paste('# 나\n1. 다 '+link+'\n   1. 라');text('# 가\n# 나\n1. 다 '+link+'\n   1. 라')
    start('# 가\n1. ');paste('   1. 다 '+link);text('# 가\n   1. 다 '+link)
    # The page of a line stays with it, and those of the pasted lines with them.
    other=link.replace('-3)','-5)').replace('p.3','p.5');start('1. 하나 '+link);keys('ArrowLeft');paste('둘\n1. 셋 '+other);text('1. 하둘 '+link+'\n1. 셋나 '+other)
    start('1. 하나 '+link);keys('Home','Shift+End');paste('둘 '+other+'\n셋');text('1. 둘 '+other+'\n1. 셋')
    # Also in a slow browser a letter that takes the place of several lines comes without the letters of the button or the formula after them.
    p.evaluate("()=>{window.slow=()=>{const t=performance.now();while(performance.now()-t<80);};$('#out').addEventListener('beforeinput',slow)}")
    start('# 주제\n1. 하나 '+link);keys('ControlOrMeta+a');k.type('다');text('# 다');keys('ControlOrMeta+z');text('# 주제\n1. 하나 '+link);p.evaluate("$('#out').removeEventListener('beforeinput',slow)")
    # Stars that make nothing stand out are letters.
    for line in ('1. x**2','1. `x**2 + y**2`'):start(line);keys('ControlOrMeta+b');text(line)
    # A body below any line, written as in the journal: lists, boxes, code and quotes go on by themselves, and an empty line leads out.
    b=' '*9;signs=lambda:[x.strip() for x in p.locator('#out .outNumber').all_inner_texts()]
    start('1. 하나\n      - 둘');keys('Tab');text('1. 하나\n'+b+'둘');keys('Shift+Tab');text('1. 하나\n      - 둘');keys('Tab','Enter');k.type('- 가');keys('Enter');k.type('나');keys('Tab');text(f'1. 하나\n{b}둘\n{b}- 가\n{b}  - 나')
    keys('Shift+Tab','Enter','Enter');text(f'1. 하나\n{b}둘\n{b}- 가\n{b}- 나\n{b}');keys('Enter');text(f'1. 하나\n{b}둘\n{b}- 가\n{b}- 나\n1. ');k.type('셋');assert signs()==['1.','2.'],signs()
    start('# 가\n'+b);k.type('[] 할 일');keys('Enter');k.type('다음');text(f'# 가\n{b}- [ ] 할 일\n{b}- [ ] 다음');p.locator('#out .mdMark input').first.click();text(f'# 가\n{b}- [x] 할 일\n{b}- [ ] 다음')
    start('# 가\n'+b);k.type('```py');keys('Enter');k.type('if x:');keys('Enter');k.type('  y = x**2');keys('Enter','Enter');k.type('z');text(f'# 가\n{b}```py\n{b}if x:\n{b}  y = x**2\n{b}\n{b}  z\n{b}```');keys('Backspace','Backspace','Backspace');text(f'# 가\n{b}```py\n{b}if x:\n{b}  y = x**2\n{b}\n{b}```')
    # Code of a body that has no end changes nothing in the lines after it, and a body does not count.
    start(f'1. 가\n{b}```\n1. 나 **다**\n{b}1. 라\n1. 마');assert p.locator('#out .mdB').count()==1 and signs()==['1.','2.','3.'],signs()
    # Backspace takes the dot, joins the lines and joins a body with the preceding line. A body stays below its line whatever level that gets.
    start(f'1. 가\n{b}나\n{b}- 다');keys('Home','Backspace');text(f'1. 가\n{b}나\n{b}다');keys('Backspace');text(f'1. 가\n{b}나다');keys('Home','Backspace');text('1. 가나다')
    start(f'1. 가\n{b}나');keys('ArrowUp','Tab');text(f'   1. 가\n{b}나');keys('End','Enter');text(f'   1. 가\n{b}\n{b}나')
    # Bold is written as in the journal there. Pasted lines are all of the body, with their own room, and lines copied from one are a body again.
    start(f'# 가\n{b}나');keys('Shift+Home','ControlOrMeta+b');text(f'# 가\n{b}**나**');keys('ControlOrMeta+z');keys('End','Enter');paste('- 다\n  - 라\n\n끝\n');text(f'# 가\n{b}나\n{b}- 다\n{b}  - 라\n{b}\n{b}끝\n{b}');start('# ');paste(f'# 가\n{b}  나\n1. 다');text(f'# 가\n{b}  나\n1. 다')
    # Markdown block syntax enters a body without a separate mode change.
    for token,raw in [('## ','## '),('> ','> '),('[] ','- [ ] '),('```','```')]:
      start('');k.type(token);text(b+raw)
    start('');paste('```py\n  f()\n\n```');text(b+'```py\n'+b+'  f()\n'+b+'\n'+b+'```')
    # Pasted code keeps all of its room, others get a copied body without its marks, and in an outline it is one again.
    start(f'# 가\n{b}');paste('f(a,\n            b)');text(f'# 가\n{b}f(a,\n{b}            b)');start(f'# 가\n{b}');paste(b);text(f'# 가\n{b}')
    copy="()=>{const d=new DataTransfer();document.activeElement.dispatchEvent(new ClipboardEvent('copy',{clipboardData:d,bubbles:true,cancelable:true}));return d.getData('text/plain')}"
    start(f'# 가\n{b}나\n{b}  다\n# 라');keys('ArrowUp','Home','Shift+ArrowUp');assert p.evaluate(copy)=='나\n';keys('End','ArrowDown','End','Shift+ArrowUp','Shift+Home');had=p.evaluate(copy);assert had=='나\n  다',had
    keys('ControlOrMeta+End');paste(had);text(f'# 가\n{b}나\n{b}  다\n# 라나\n{b}  다');start(f'# 가\n{b}');paste(had);text(f'# 가\n{b}나\n{b}  다');start('# 가\n# ');paste(had);text(f'# 가\n{b}나\n{b}  다')
    start(f'# 가\n{b}{b}f()');p.evaluate("$('#out').view.dispatch({selection:{anchor:12,head:24}})");had=p.evaluate(copy);start('# 가\n# ');paste(had);text(f'# 가\n{b}{had}')
    # A split line keeps its page in its first part, but not in code.
    start(f'# 가\n{b}- 나다 {link}');keys('ArrowLeft','Enter');text(f'# 가\n{b}- 나 {link}\n{b}- 다');k.type('라');text(f'# 가\n{b}- 나 {link}\n{b}- 라다');start(f'# 가\n{b}나 {link}');keys('Enter');k.type('다');text(f'# 가\n{b}나 {link}\n{b}다');start(f'# 가\n{b}나다라 {link}');keys('ArrowLeft','Shift+ArrowLeft','Enter');text(f'# 가\n{b}나 {link}\n{b}라')
    # A table and a formula show, and a click or the keys open them.
    start(f'1. 가\n{b}| a | b |\n{b}|---|---|\n{b}| 1 | 2 |\n{b}끝 $x^2$ 이고\n{b}$$\n{b}\\sum_i x_i\n{b}$$\n1. 나');until("document.querySelectorAll('#out .katex').length===2");assert p.locator('#out td').count()==2 and p.locator('#out .cm-line').count()==3,p.locator('#out .cm-content').inner_html()
    p.locator('#out td').first.click();assert p.locator('#out td').count()==0;k.press('ControlOrMeta+End');until("document.querySelectorAll('#out td').length===2");p.locator('#out tex-math.display').click();assert p.locator('#out .mdCode').count()==3
    # On ruled paper what follows a formula, a table and code stands on the lines again.
    p.evaluate("()=>{const e=$('#out');e.className='outlineBox';e.dataset.paper='lines';e.style.setProperty('--row','32px')}");start(f'1. 가 `x`\n{b}$$\n{b}\\sum_i x_i\n{b}$$\n{b}| a | b |\n{b}|---|---|\n{b}| 1 | $\\frac{{a}}{{b}}$ |\n{b}나 $\\dfrac{{a}}{{b}}$ `x`\n1. 다')
    until("document.querySelectorAll('#out .katex').length===3");high=p.evaluate("[...document.querySelector('#out .cm-content').children].map(e=>e.getBoundingClientRect().height)");assert len(high)==5 and all(abs(h/32-round(h/32))<.05 for h in high),high
    # Copied it is what other apps read, as in the backup, see TestOutlineBodyInMarkdown.
    assert p.evaluate("t=>outlineMarkdown(t)",f'# 가\n{b}나\n{b}  다\n1. 라 {link}\n{b}| 마 |\n   1. 바\n{b}사\n      - 아\n{b}자\n---\n# 차')=='# 가\n\n나\n  다\n1. 라 (p.3)\n\n   | 마 |\n   1. 바\n\n      사\n      - 아\n\n        자\n\n---\n# 차'
    p.evaluate("$('#out').remove()")

    # --- the window
    file=tmp/'격자 입문.pdf';file.write_bytes(paper);p.locator('#side .projnav').nth(1).click();p.locator('#files').set_input_files(str(file));p.locator('#archive a').first.wait_for()
    of=p.evaluate('filter');saved=lambda:p.evaluate("id=>journalDays().flatMap(([d,v])=>v.parts||[]).filter(x=>x.id==='outline-'+id).map(x=>x.text)",of)
    def window(click):
      with c.expect_page() as w:click()
      o=w.value;o.set_default_timeout(16000);o.set_viewport_size(dict(width=460,height=720));o.locator('md-text .cm-content').wait_for();return o
    o=window(lambda:p.locator('[data-a=outline]').click());o.close();until("outlineWindow.closed")
    p.evaluate("goView('general')");shot(p,'general')
    assert p.locator('[data-outline-opening=window]').get_attribute('aria-pressed')=='true'
    p.locator('[data-outline-opening=inline]').click();until("prefs.outlineInline && !document.querySelector('[data-outline-opening=inline]').disabled")
    p.locator('[data-a=leaveSettings]').first.click()
    p.locator('[data-a=outline]').click();inside=p.locator('.inlineOutline')
    inside.locator('md-text .cm-content').wait_for();assert len(c.pages)==1
    p.keyboard.press('Escape');inside.wait_for(state='detached')
    p.locator('[data-a=outline]').click();o=window(lambda:inside.locator('[data-do=window]').click());until("document.activeElement.classList.contains('cm-content')",o);assert saved()==[] and o.title().startswith('목차표 · ')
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
    # A separate outline button leaves the four reading tabs available.
    assert p.locator('.besideTabs button').all_inner_texts()==['일지','주석','질문','번역']
    p.locator('.pdfScroll').focus();p.keyboard.press('l');until("reader.el.classList.contains('cover')")
    p.keyboard.press('l');until("!reader.el.classList.contains('cover')")
    p.locator('.outlineWhere').click();p.locator('[data-place=window]').click()
    assert p.evaluate("reader.tab==='notes' && prefs.outlineInline")
    # The tab beside the paper is the same outline. Either follows the other.
    p.locator('.openOutline').click();side=p.locator('.paperOutline');side.locator('.cm-line').first.click(position={'x':10,'y':10});p.keyboard.press('ControlOrMeta+End');p.keyboard.type('!');assert o.evaluate("document.querySelector('md-text').value")==whole.replace('secret. ','secret.! ');shot(p,'outlinetab')
    o.locator('md-text .cm-content').click();w.press('ControlOrMeta+End');w.press('Backspace');assert side.locator('md-text').evaluate('e=>e.value')==whole==saved()[0]
    # The page at the end of a line opens the paper there and marks the words.
    p.locator('.pdfPage').fill('2');p.locator('.pdfPage').press('Enter');o.locator('.outSource').first.click();until("$('.pdfPage').value==='1'");p.locator('.page[data-page-number="1"] .pdfMarks .hot').first.wait_for()
    # Undoing goes on after another tab was looked at, and stays within the day that has the outline.
    p.locator('[data-beside=notes]').click();p.locator('.openOutline').click();side.locator('.cm-line').first.click(position={'x':10,'y':10});p.keyboard.press('ControlOrMeta+End');p.keyboard.type('?');p.keyboard.press('ControlOrMeta+z');assert saved()==[whole],saved()
    p.evaluate("of=>{const day=normalize({parts:[{id:'outline-'+of,title:'목차표',text:'# 먼저 쓴 목차'}]});others.set('2020-01-01',{now:day,base:day});drawOutline()}",of);o.locator('md-text .cm-content').click();w.press('ControlOrMeta+z')
    assert o.evaluate("document.querySelector('md-text').value")=='# 먼저 쓴 목차' and saved()==[whole,'# 먼저 쓴 목차'];p.evaluate("others.delete('2020-01-01');drawOutline()")
    # Nothing is written while the app has a longer task, and the cursor is there again after it.
    p.evaluate("()=>{run(()=>new Promise(r=>window.taskDone=r))}");until("!!window.taskDone");assert o.evaluate("document.body.inert");w.type('잃을 글');p.evaluate("taskDone()");until("!document.body.inert&&document.activeElement.matches('.cm-content')",o);assert saved()==[whole]
    # Another project has its own.
    o.locator('.outlinePick').click();shot(o,'outlinepick');o.locator('.outlineMenu [data-of]').first.click();w.press('ControlOrMeta+z');assert o.evaluate("document.querySelector('md-text').value")=='';w.type('다른 주제');assert saved()==[whole]
    o.locator('.outlinePick').click();o.locator(f'.outlineMenu [data-of="{of}"]').click();assert o.evaluate("document.querySelector('md-text').value")==whole
    # Closed, its lines go to the end, which is said.
    o.close();until('outlineWindow.closed');p.locator('[data-beside=notes]').click();pick(0);p.keyboard.press('o');p.locator('.toast',has_text='목차표에 넣었습니다').wait_for();assert saved()==[whole+'\n1. Learning with Errors '+page] and side.locator('md-text').evaluate('e=>e.value')==saved()[0]
    # The outline moves to its own window without changing the saved reading width or losing the cursor.
    p.locator('.openOutline').click()
    side.locator('.outLine').nth(1).click();p.keyboard.press('End');p.keyboard.press('ArrowLeft')
    pos=side.locator('md-text').evaluate('e=>e.view.state.selection.main.head')
    width=p.locator('#pdfReader').bounding_box()['width']
    p.evaluate("()=>{window.realOpen=window.open;window.open=()=>null}")
    side.locator('[data-do=window]').click();assert side.is_visible() and p.evaluate("reader.tab==='outline'")
    p.evaluate("()=>{window.open=window.realOpen}")
    o=window(lambda:side.locator('[data-do=window]').click());w=o.keyboard;assert o.locator('.outSource').count()==3
    until("reader.tab==='notes' && !prefs.paperWide")
    assert side.is_hidden() and p.locator('#pdfReader').bounding_box()['width']==width
    assert o.locator('md-text').evaluate('e=>e.view.state.selection.main.head')==pos
    shot(p,'outlinedetached')
    o.close();until("outlineWindow.closed");assert side.is_hidden()
    p.set_viewport_size(dict(width=750,height=860));p.locator('#pdfReader.cover').wait_for()
    p.locator('.outlineWhere').click();p.locator('[data-place=side]').click();side.wait_for()
    old=saved()[0];p.keyboard.type('l');assert side.is_visible() and saved()[0]!=old;p.keyboard.press('Backspace');assert saved()[0]==old
    p.locator('.pdfScroll').focus();p.keyboard.press('l');until("reader.tab===''")
    p.keyboard.press('l');until("reader.tab==='outline'")
    o=window(lambda:side.locator('[data-do=window]').click());until("reader.tab===''");assert side.is_hidden()
    o.close();until("outlineWindow.closed")
    p.set_viewport_size(dict(width=1360,height=860));p.locator('#pdfReader:not(.cover)').wait_for()
    p.locator('.outlineWhere').click();shot(p,'outlinewhere')
    o=window(lambda:p.locator('[data-place=window]').click());w=o.keyboard
    until("reader.tab==='notes'");p.locator('.openOutline').click();until("reader.tab==='outline'")
    assert not o.is_closed() and side.is_visible()

    # One editor and undo history across manual and automatic breaks, also beside the paper.
    def value():return o.locator('md-text').evaluate('e=>e.value')
    def numbers():return o.locator('.outNumber').all_inner_texts()
    def show(t):p.evaluate("t=>{writeOutline(t);drawOutline()}",t)
    def lines():return o.evaluate("[...document.querySelectorAll('.outLine')].map(e=>[e.offsetLeft,e.offsetTop,e.offsetHeight])")
    start=saved()[0];page1='# 가\n1. 나\n1. 다';page2='1. 라\n   1. 마';split=page1+'\n---\n'+page2
    show(page1+'\n'+page2);o.locator('.outLine').nth(2).click();w.press('End');o.locator('[data-do=page]').click()
    assert value()==split==saved()[0] and numbers()==['1.','2.','3.','1)'],(value(),numbers(),saved());shot(o,'outlinepages')
    assert side.locator('md-text').count()==1 and side.locator('.across').count()==0 and side.locator('.outCut').count()==1
    w.press('ControlOrMeta+z');assert value()==page1+'\n'+page2,value()
    w.press('ControlOrMeta+Shift+z' if sys.platform=='darwin' else 'Control+y');assert value()==split,value()
    w.press('Control+Enter');assert value()==split.replace('---','---\n---') and numbers()==['1.','2.','3.','1)'],value()
    w.press('ControlOrMeta+z');assert value()==split
    w.press('ArrowLeft');w.type('!');w.press('ArrowRight');w.type('?');assert value()==page1+'!\n---\n1. ?라\n   1. 마',value()
    w.press('Home');w.press('Backspace');w.press('Backspace');assert value()==page1+'!\n'+b+'?라\n   1. 마',value()
    # Another computer begins a page before the one being written on. The cursor stays by its words.
    show('# 가\n# 나\n---\n# 다라');o.locator('.outLine').nth(2).click();w.press('End');w.press('ArrowLeft')
    show('# 가\n---\n# 나\n---\n# 다라');w.type('|');assert value()=='# 가\n---\n# 나\n---\n# 다|라',value()
    show('# 가\n# 나\n# 다|라');w.type('!');assert value()=='# 가\n# 나\n# 다|!라',value()
    show('# 가\n---\n# 나\n---\n# 다');o.set_viewport_size(dict(width=1000,height=700));o.locator('[data-across="3"]').click()
    until("document.querySelectorAll('.sheets > div').length===1",o)
    pos=lines();assert pos[0][0]<pos[1][0]<pos[2][0] and len(set(x[1] for x in pos))==1,pos
    o.set_viewport_size(dict(width=480,height=720));until("document.querySelector('.outNarrow').innerText.includes('2단')",o)
    assert o.locator('[data-across="3"]').get_attribute('aria-pressed')=='true'
    long='# 제목\n'+'\n'.join('1. 내용 '+str(i) for i in range(80));show(long)
    until("document.querySelectorAll('.sheets > div').length>=2",o)
    pos=lines();cut=next(i for i,r in enumerate(pos) if r[0]>pos[0][0])
    assert abs(pos[cut][1]-pos[0][1])<2 and value()==long,(cut,pos[:cut+1]);shot(o,'outlineflow')
    o.locator('.outLine').nth(cut-1).click();w.press('ArrowDown');w.press('End');w.type('!')
    assert value().split('\n')[cut].endswith('!'),value()
    o.set_viewport_size(dict(width=380,height=720));until("document.querySelector('[data-do=page]').innerText.includes('쪽 나누기')",o)
    assert len(set(r[0] for r in lines()))==1
    o.set_viewport_size(dict(width=480,height=720));o.locator('[data-across="1"]').click()
    # Density reflows the document without scrolling away from the active paragraph.
    o.locator('md-text').evaluate("e=>e.enter(e.value.indexOf('내용 49'))")
    caret="()=>{const v=document.querySelector('md-text').view;return v.coordsAtPos(v.state.selection.main.head).top}"
    until("("+caret+")()>75 && ("+caret+")()<innerHeight",o)
    o.locator('[data-do=looks]').click();top=o.evaluate(caret)
    o.locator('[name=compact]').check();assert abs(o.evaluate(caret)-top)<3,(top,o.evaluate(caret))
    o.locator('[name=compact]').uncheck();w.press('Escape')
    # Number clicks affect one start. The shape belongs to every outline, including the tab.
    show('# 제목\n1. 처음\n1. 둘\n1. 셋');o.locator('.outNumber').nth(1).click();o.locator('[data-do=restart]').click()
    o.locator('[name=start]').fill('5');assert numbers()==['1.','5.','6.'] and '5) 둘' in saved()[0],(numbers(),value())
    o.locator('[data-look=shape1][data-v="가."]').click();assert numbers()==['가.','마.','바.'] and side.locator('.outNumber').all_inner_texts()==numbers()
    shot(o,'outlinenumber');o.locator('[data-do=continue]').click();assert numbers()==['가.','나.','다.']
    o.locator('[data-look=shape1][data-v="1."]').click();w.press('Escape')
    # A typed shortcut is one undo step, separate from the characters typed.
    show('# ' + '새');o.locator('.outLine').first.click();w.press('End');w.press('Enter');w.type('1) ')
    assert value()=='# 새\n   1. ',value()
    w.press('ControlOrMeta+z');assert value()=='# 새\n1. 1) ',value()
    # A multiline selection keeps the body, the link and the selection through colour changes.
    original='# 제목\n1. 하나 '+page+'\n'+b+'본문';show(original)
    o.locator('md-text').evaluate("e=>{e.focus();e.view.dispatch({selection:{anchor:8,head:e.value.length}})}")
    o.locator('[data-format="#c2311f"]').click();assert value().count('<font')==2 and '</font> '+page in value(),value()
    o.locator('[data-format="#7440b8"]').click();assert value().count('<font')==2 and '#c2311f' not in value(),value()
    o.locator('[data-format=clear]').click();assert value()==original,value()
    w.press('End');w.press('Shift+Home');o.locator('[data-format=italic]').click();assert value().endswith(b+'*본문*'),value()
    o.locator('[data-format="#7440b8"]').click()
    o.locator('[data-format="#7440b8"][aria-pressed=true]').wait_for();shot(o,'outlineink')
    w.press('ControlOrMeta+Shift+h');assert value().endswith(b+'*본문*'),value()
    o.locator('.outFormat input[type=color]').fill('#a12c3f')
    until("document.querySelector('md-text').value.includes('#a12c3f')",o)
    assert value().endswith(b+'*<font color="#a12c3f">본문</font>*'),value()
    w.press('ControlOrMeta+z');w.press('ControlOrMeta+z');w.press('ControlOrMeta+z')
    o.locator('.outLine').first.click(button='right');o.locator('[data-do=undo]').click();assert value()==original,value()
    show('# 가\n---\n# 나\n---\n# 다')

    # --- the looks: at once in every place, and only what was changed is kept
    look=lambda prop,i=0:o.evaluate("([p,i])=>getComputedStyle(document.querySelectorAll('.outLine')[i])[p]",[prop,i])
    o.locator('[data-do=looks]').click();o.locator('.outlineMenu [data-look=level][data-v="0"]').click()
    o.locator('.outlineMenu input[type=color]').fill('#127856');assert look('color')=='rgb(18, 120, 86)'
    o.locator('[title="보라"]').click();o.locator('[data-look=italic0]').click();o.locator('[data-look=bold0]').click();size=o.locator('[type=range][name=size0]');size.focus();o.keyboard.press('ArrowRight');o.locator('[data-look=paper][data-v=lines]').click();shot(o,'outlinelooks')
    assert [look(x) for x in ('color','fontStyle','fontWeight','fontSize')]==['rgb(116, 64, 184)','italic','400','19.5px'],[look(x) for x in ('color','fontStyle','fontWeight','fontSize')]
    rows=o.evaluate("[...document.querySelectorAll('.outLine')].map(e=>e.offsetHeight)");assert len(set(rows))==1,rows
    assert side.locator('.outLine').first.evaluate('e=>getComputedStyle(e).color')=='rgb(116, 64, 184)'
    until("looksText===null");assert p.evaluate("JSON.parse(app.sync.looks)")=={'color0':'#7440b8','italic0':True,'bold0':False,'size0':19.5,'paper':'lines'},p.evaluate("app.sync.looks")
    # Compact view keeps the custom sizes and changes the ruled row in both places.
    compact=o.locator('[name=compact]');compact.check()
    assert look('fontSize')=='17px' and look('lineHeight')=='26px', [look('fontSize'),look('lineHeight')]
    assert side.locator('.outLine').first.evaluate('e=>getComputedStyle(e).fontSize')=='17px'
    assert o.locator('.lookMeasure[data-name=size0] output').inner_text()=='적용 17px'
    assert o.locator('.lookDefault').count()==3
    for key,val,base in [('size0','18.5','19.5'),('indent','17','24'),('spacing','133','150')]:
      field=o.locator(f'[type=number][name={key}]');slider=o.locator(f'[type=range][name={key}]')
      assert field.input_value()==base
      field.fill(val);field.press('Enter')
      assert slider.input_value()==val and p.evaluate("k=>looksNow()[k]",key)==float(val)
      field.fill('');field.press('Tab');assert field.input_value()==val
      field.fill('999');field.press('Enter');assert field.input_value()==val
      field.fill(base);field.press('Enter');assert slider.input_value()==base
    until("looksText===null");assert p.evaluate("JSON.parse(app.sync.looks).size0===19.5 && JSON.parse(app.sync.looks).compact")
    compact.uncheck();assert look('fontSize')=='19.5px' and look('lineHeight')=='32px'
    compact.check();shot(o,'outlinecompact')
    o.locator('[data-look=plain]').click();assert not compact.is_checked();o.keyboard.press('Escape');assert o.locator('.outlineMenu').is_hidden() and look('color')=='rgb(194, 49, 31)';until("looksText===null&&app.sync.looks==='{}'")
    # What was chosen just before the window closes is kept, too, and what comes from elsewhere is seen without more ado.
    assert p.evaluate("async()=>{setLook('indent',40);const free=await readyToClose();return [free,looksText,app.sync.looks]}")==[True,None,'{"indent":40}'];p.evaluate("()=>{app.sync={...app.sync,looks:'{\"color0\":\"#1d5bc4\"}'};render()}");assert look('color')=='rgb(29, 91, 196)'
    p.evaluate("async()=>{setLook('plain');await saveLooks()}")

    # --- another one of the same project, with a name. The key and the tab stay with the one that was open last.
    ids=lambda:p.evaluate("of=>outlinesOf(of).map(x=>[outlineTitle(x),x.text])",of);both=saved()[0]
    o.locator('.outlinePick').click();o.locator('[data-do=new]').click();o.keyboard.type('기법');o.locator('.outlinePick').click();o.locator('.outlineTitleActions [data-do=rename]').click();o.locator('.outlineMenu input').fill('증명 기법');o.keyboard.press('Enter')
    assert ids()==[['목차표',both],['증명 기법','# 기법']] and o.title().startswith('증명 기법 · '),(ids(),o.title())
    until('saved===version');assert p.evaluate("of=>[prefs.outlines[of],outlineNow().id]",of)[0]==p.evaluate("outlineNow().id")
    p.locator('[data-beside=notes]').click();pick(0);p.keyboard.press('o');assert ids()[1][1].endswith('Learning with Errors '+page)
    # Whether to delete one is asked for that one only. The question goes when another one is opened in the tab.
    p.locator('.openOutline').click();o.locator('.outlinePick').click();o.locator('.outlineMenu [data-do=drop]').click();side.locator('.outlinePick').click();side.locator('.outlineMenu [data-to]').first.click();assert o.locator('.outlineMenu').is_hidden() and o.title().startswith('목차표 · ')
    side.locator('.outlinePick').click();side.locator('.outlineMenu [data-to]').nth(1).click();p.locator('[data-beside=notes]').click()
    o.locator('.outlinePick').click();shot(o,'outlinetwo');o.locator('.outlineMenu [data-do=drop]').click();o.locator('[data-do=dropped]').click();assert ids()==[['목차표',both]] and value()==both
    p.evaluate("t=>{writeOutline(t);drawOutline()}",start);until('saved===version');p.locator('.openOutline').click()

    # --- the day on which it was begun names it, and is no day of the journal by it once it is empty. It goes with its page.
    p.locator('.pdfClose').click();card=p.locator('#archive [data-outline]');assert card.count()==1 and '공개키 암호' in card.inner_text();shot(p,'outlinecard');card.click();assert inside.locator('md-text').evaluate('e=>e.value')==start;shot(p,'inlineoutline')
    inside.locator('[data-a=close]').click();inside.wait_for(state='detached')
    # A prior empty copy must not redirect the card to a different day. Long names and the
    # four outline actions share a shelf with papers, even at the narrow two-column width.
    p.evaluate("""()=>{
      const id='outline-'+filter,old=normalize({parts:[{id,title:'목차표',text:''}]});
      others.set('2019-01-01',{now:old,base:old});
      state.projects.push({id:'sub',parent:filter,name:'실험 방법과 관찰 자료 정리',color:'#236345'});
      state.entries['2020-12-31']={projects:[filter,'sub'],files:[{id:'old',name:'자료.txt',kind:'note',size:3}],
        parts:[{id:'outline-sub',title:'여러 가지 연구 자료를 함께 살펴보는 긴 제목의 목차표',text:'# 비교'}]};
      render()
    }""")
    for width in (1200,376):
      p.set_viewport_size(dict(width=width,height=940))
      checks=p.evaluate("""()=>[...document.querySelectorAll('.shelf .material')].map(c=>{
        const rect=e=>e.getBoundingClientRect(), card=rect(c),day=rect(c.querySelector('.lastDay')),tag=rect(c.querySelector('.tag'));
        return [card.top,day.top,Math.abs(day.top-tag.top)<1 && tag.left>day.right &&
          [...c.querySelectorAll('button,.tag,a[download]')].every(e=>rect(e).right<=card.right+1 && rect(e).left>=card.left-1)]
      })""")
      assert len(checks)==4 and all(ok for _,_,ok in checks),checks
      for top,day_y,_ in checks:assert all(abs(y-day_y)<1 for t,y,_ in checks if abs(t-top)<1),checks
      shot(p,'shelf-'+str(width))
    p.set_viewport_size(dict(width=1360,height=860))
    card.filter(has_text='공개키 암호').click()
    assert inside.locator('md-text').evaluate('e=>e.value')==start and p.evaluate("outlineNow().day===dayNow()")
    p.keyboard.press('Escape')
    p.evaluate("()=>{others.delete('2019-01-01');delete state.entries['2020-12-31'];state.projects.pop();render()}")
    # The journal keeps an outline with a name and no words without a field for these.
    p.evaluate("()=>{state.entries['2020-01-03']={parts:[{id:'outline-'+filter+'_0123456789ab',title:'빈 것'}]};render()}");assert card.count()==2 and '빈 것' in card.first.inner_text();p.evaluate("()=>{delete state.entries['2020-01-03'];render()}")
    p.evaluate("goView('home')");row=p.locator('#dayNotes [data-outline]');assert row.count()==2 and '목차표' in p.locator('.dayFiles').inner_text();shot(p,'outlineday')
    assert '목차표 2개' in p.locator('.dayFiles summary').inner_text()
    assert p.evaluate("""()=>{const el=$('.dayFiles'),det=el.querySelector('details'),was=det.open,pr=$$('#dayNotes [data-outline]').map(b=>outlineOwner(b.dataset.outline)).find(Boolean),name=pr.name;
      det.open=true;el.style.width='301px';pr.name='긴 프로젝트 이름 '.repeat(9);drawDayNotes();
      const ok=el.scrollWidth<=el.clientWidth && $$('#dayNotes [data-outline] .strong').every(n=>n.clientWidth>180);
      pr.name=name;el.style.width='';det.open=was;drawDayNotes();return ok}""")
    o.locator('md-text .cm-content').click();w.press('ControlOrMeta+a');w.press('Backspace');until("$$('#dayNotes [data-outline]').length===1");assert saved()==[''];w.press('ControlOrMeta+z');until("$$('#dayNotes [data-outline]').length===2");until('saved===version')
    p.reload();p.locator('#work .cm-content').wait_for()
    for _ in range(50):
      if o.is_closed():break
      p.wait_for_timeout(100)
    assert o.is_closed() and len(saved()[0].split('\n'))==5;p.locator('.dayFiles summary').click();row.first.click();o=window(lambda:inside.locator('[data-do=window]').click());assert o.locator('.cm-line').count()>0
    # Emptied, it is nothing that the calendar has to know.
    o.locator('md-text .cm-content').click();o.keyboard.press('ControlOrMeta+a');o.keyboard.press('Backspace');until('saved===version');assert saved()==[''];p.reload();p.locator('#work .cm-content').wait_for();assert not errors,errors
    # User links work in the journal and in either outline host. Code examples are not references.
    assert p.evaluate("wikiRefs('`[[기초 공부]]`').length")==0
    p.locator('#work .cm-content').click();p.keyboard.type('[[기초');p.locator('#wikiOptions [role=option]').first.wait_for()
    shot(p,'wikisearch');p.keyboard.press('Enter');journal=p.locator('#work .wikiLink')
    assert journal.inner_text()=='기초 공부'
    journal.click();p.locator('#study .backLinks').click();p.locator('.refRow').first.click()
    until("view==='home' && $('#work').view.hasFocus")
    assert p.locator('#work').evaluate('e=>e.value').startswith('[[project:')
    p.locator('#side .projnav').nth(1).click();assert p.evaluate('prefs.outlineInline')
    p.locator('[data-a=outline]').click();inside.locator('.cm-content').wait_for()
    p.keyboard.press('ControlOrMeta+End');p.keyboard.press('Enter');p.keyboard.type('[[격자')
    p.locator('.wikiOptions button',has_text='격자 입문.pdf').click()
    inside.locator('.wikiLink').first.click();p.locator('#pdfReader .backLinks').wait_for()
    p.locator('#pdfReader .backLinks').click();p.locator('.refRow',has_text='격자 입문').first.click()
    inside.locator('.wikiLink').first.wait_for();shot(p,'wikiback')
    assert inside.locator('md-text').evaluate("e=>e.value.slice(e.view.state.selection.main.head).startsWith('[[paper:')")
    p.keyboard.press('Escape');inside.wait_for(state='detached');until('saved===version')
    # The card actions leave the project open and only change the selected outline.
    card=p.locator('#archive .material').filter(has=p.locator('[data-outline]')).first
    card.locator('[data-outline-action=rename]').click();p.locator('.outlineRename input').fill('참고 목차');p.keyboard.press('Enter')
    until("document.querySelector('#archive [data-outline] .name').textContent==='참고 목차'")
    card.locator('[data-outline-action=drop]').click();assert '참고 목차' in p.locator('#overlay .modal').inner_text()
    p.keyboard.press('Escape');assert card.is_visible()
    o=window(lambda:card.locator('[data-outline-action=window]').click());o.keyboard.press('ControlOrMeta+End');o.keyboard.type(' [[기초')
    # The popup can finish resizing after suggestions are already visible.
    o.locator('#wikiOptions button').first.wait_for();o.set_viewport_size(dict(width=410,height=680))
    o.locator('#wikiOptions button').first.click();assert o.locator('.wikiLink').count()>=2
    o.close();until('outlineWindow.closed && saved===version')
    card.locator('[data-outline-action=drop]').click();p.locator('[data-outline-confirm]').click();until("!document.querySelector('#archive [data-outline]')")
    p.evaluate("goView('home')");until("saved===version")
    # When only an outline provides a day's preview, its words and its date lead to distinct destinations.
    p.evaluate("""()=>{filter='';draft=normalize({parts:[{id:'outline-all',title:'일지 연결',text:'# 오늘의 목차표'}]});mark();drawBook()}""")
    until("saved===version");p.set_viewport_size(dict(width=1320,height=1400))
    p.locator('.cal .now .outlinePreview').click();assert inside.locator('md-text').evaluate('e=>e.value')=='# 오늘의 목차표'
    p.keyboard.press('Escape');p.locator('.cal .now .previewDayTarget').click(position={'x':6,'y':6});assert not inside.is_visible()
    p.locator('.timeline .outlinePreview').first.click();inside.wait_for();p.keyboard.press('Escape')
    assert not errors,errors
    # Project actions create separate named outlines and import files without replacing the current one.
    p.locator('#side .projnav').nth(1).click();until("view==='project'")
    assert p.evaluate('prefs.outlineInline')
    p.locator('[data-a=outline]').click();inside.locator('.cm-content').wait_for()
    p.keyboard.press('ControlOrMeta+a');p.keyboard.type('보존할 첫 목차')
    original_outline=p.evaluate("({...outlineNow()})")
    p.keyboard.press('Escape');inside.wait_for(state='detached');until('saved===version')
    p.locator('[data-a=newOutline]').click()
    p.locator('#outlineCreate input[name=title]').fill('별도 이름 목차')
    p.locator('#outlineCreate button[type=submit]').click();inside.locator('.cm-content').wait_for()
    second_outline=p.evaluate("({...outlineNow()})")
    assert second_outline['id']!=original_outline['id'] and second_outline['title']=='별도 이름 목차',second_outline
    assert p.evaluate('outlineOf(outlineNow().id)===filter')
    p.keyboard.type('두 번째 내용');p.keyboard.press('Escape');inside.wait_for(state='detached');until('saved===version')
    source=tmp/'사용자 목차.md'
    source_text='# 가져온 제목\n1. 항목 [p.3](#pdf-0123456789ab-3)\n\n본문 문단\n\n```python\nvalue = 1\n```\n'
    source.write_text(source_text,encoding='utf-8')
    def import_outline(path):
      with p.expect_file_chooser() as chooser:p.locator('[data-a=importOutline]').click()
      chooser.value.set_files(str(path));inside.locator('.cm-content').wait_for()
      until('saved===version')
      return p.evaluate("({...outlineNow()})")
    imported=import_outline(source)
    assert imported['title']=='사용자 목차' and imported['id'] not in (original_outline['id'],second_outline['id']),imported
    assert all(part in imported['text'] for part in ('# 가져온 제목','[p.3](#pdf-0123456789ab-3)','         본문 문단','         ```python','         value = 1')),imported['text']
    p.keyboard.press('Escape');inside.wait_for(state='detached')
    duplicate=import_outline(source)
    assert duplicate['id']!=imported['id'] and duplicate['title']=='사용자 목차 2',duplicate
    assert duplicate['text']==imported['text'] and source.read_text(encoding='utf-8')==source_text
    inside.locator('[data-do=pick]').click()
    with p.expect_download() as download:inside.locator('[data-do=export]').click()
    exported=tmp/download.value.suggested_filename
    assert exported.suffix.lower()=='.md',exported
    download.value.save_as(str(exported))
    markdown=exported.read_text(encoding='utf-8')
    assert all(part in markdown for part in ('# 가져온 제목','본문 문단','```python','value = 1')),markdown
    p.keyboard.press('Escape')
    if inside.is_visible():p.keyboard.press('Escape')
    inside.wait_for(state='detached')
    roundtrip=import_outline(exported)
    assert roundtrip['id'] not in (imported['id'],duplicate['id']) and roundtrip['text']==imported['text'],roundtrip
    records=p.evaluate('outlinesOf(filter)')
    assert len({row['id'] for row in records})==len(records)
    assert len({row['title'] for row in records})==len(records)
    assert next(row for row in records if row['id']==original_outline['id'])['text']==original_outline['text']
    assert next(row for row in records if row['id']==second_outline['id'])['text']=='# 두 번째 내용'
    p.keyboard.press('Escape');inside.wait_for(state='detached');until('saved===version')
    assert not errors,errors
    # The card exports its own document even when another one was open last.
    with p.expect_download() as copy:
      p.locator(f'[data-outline-action=export][data-id="{second_outline["id"]}"]').click()
    file_copy=tmp/'card.md';copy.value.save_as(str(file_copy))
    assert p.evaluate("s=>readOutlineFile(s)",file_copy.read_text(encoding='utf-8'))=='# 두 번째 내용'
    # Bad encoding or a damaged structure must not replace or create an outline.
    for binary, reason in [(b'\xff\x00','UTF-8'), (b'<!-- dayfolio:outline v1 -->\n<!-- dayfolio:body 17 -->\nx','본문 줄 수')]:
      broken=tmp/'broken.md';broken.write_bytes(binary)
      with p.expect_file_chooser() as chooser:p.locator('[data-a=importOutline]').click()
      chooser.value.set_files(str(broken));p.locator('.toast',has_text=reason).first.wait_for()
      assert not inside.is_visible() and p.evaluate('outlinesOf(filter)')==records
    # On another day than today a new one begins today, which has nothing yet. It is that of the project at hand.
    p.evaluate("()=>{state.entries={};others.clear();selected='2020-01-02';draft=normalize({});draftBase=normalize({});outlineOn={id:'outline-all'};filter=taggable()[2].id}");o=window(lambda:p.evaluate("openOutline()"));o.keyboard.type('처음 쓰는 목차',delay=15)
    assert p.evaluate("[outlineNow().id==='outline-'+taggable()[2].id,outlineNow().day===dayNow(),outlineNow().text]")==[True,True,'# 처음 쓰는 목차']
    assert not errors,errors
  finally:app.terminate()
print('Table of contents: text box, window, tab, lines from a paper OK')
