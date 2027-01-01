"""Papers inside the app: the card under the pointer, the reader, quotes from a paper in the journal, notes on it, and
the conversations beside it."""
import base64,hashlib,json,os,random,subprocess,sys,tempfile,time,unicodedata
from pathlib import Path
from playwright.sync_api import sync_playwright

def pdf(pages,outline=(),link=None,pad=0,locked=False,starts=(60,),extra=(),sizes={}):
    """A PDF of the given pages, each a list of lines. Korean lines need one of pdf.js's own CMaps,
    and the rest one of its standard fonts, as no font is embedded."""
    objs=[None,None]
    def add(body):
        objs.append(body if isinstance(body,bytes) else body.encode());return len(objs)
    def stream(data):return b'<< /Length %d >>\nstream\n'%len(data)+data+b'\nendstream'
    latin=add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
    cid=add('<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HYSMyeongJo-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 1 >> /FontDescriptor << /Type /FontDescriptor /FontName /HYSMyeongJo-Medium /Flags 6 /FontBBox [0 -120 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >> /DW 1000 >>')
    korean=add(f'<< /Type /Font /Subtype /Type0 /BaseFont /HYSMyeongJo-Medium /Encoding /UniKS-UCS2-H /DescendantFonts [{cid} 0 R] >>')
    rand=random.Random(7)
    kids=[add('') for _ in pages]
    for i,lines in enumerate(pages):
        ops=b''
        for j,line in enumerate(lines):
            font,s=('F1',b'('+line.encode()+b')') if line.isascii() else ('F2',b'<'+line.encode('utf-16-be').hex().encode()+b'>')
            ops+=b'BT /%s 14 Tf %d %d Td %s Tj ET\n'%(font.encode(),starts[i%len(starts)],760-j*(24 if len(lines)<29 else 16),s)
        if i<len(extra):ops+=extra[i]
        ops+=b'%'+bytes(rand.choices(range(97,123),k=pad))+b'\n'
        content=add(stream(ops));annots=''
        if link and i==0:
            a=add(f'<< /Type /Annot /Subtype /Link /Rect [60 600 300 630] /Border [0 0 0] /Dest [{kids[link-1]} 0 R /Fit] >>')
            annots=f'/Annots [{a} 0 R]'
        objs[kids[i]-1]=f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {sizes.get(i+1,"595 842")}] /Resources << /Font << /F1 {latin} 0 R /F2 {korean} 0 R >> >> /Contents {content} 0 R {annots} >>'.encode()
    root='<< /Type /Catalog /Pages 2 0 R'
    if outline:
        top=add('');items=[add('') for _ in outline]
        for k,(title,page) in enumerate(outline):
            near=(f'/Prev {items[k-1]} 0 R ' if k else '')+(f'/Next {items[k+1]} 0 R ' if k+1<len(items) else '')
            objs[items[k]-1]=f'<< /Title <FEFF{title.encode("utf-16-be").hex()}> /Parent {top} 0 R {near}/Dest [{kids[page-1]} 0 R /Fit] >>'.encode()
        objs[top-1]=f'<< /Type /Outlines /First {items[0]} 0 R /Last {items[-1]} 0 R /Count {len(items)} >>'.encode()
        root+=f' /Outlines {top} 0 R'
    objs[0]=(root+' >>').encode()
    objs[1]=f'<< /Type /Pages /MediaBox [0 0 595 842] /Count {len(pages)} /Kids [{" ".join(f"{k} 0 R" for k in kids)}] >>'.encode()
    extra=''
    if locked:
        key=add('<< /Filter /Standard /V 1 /R 2 /P -4 /O <'+'11'*32+'> /U <'+'22'*32+'> >>');extra=f'/Encrypt {key} 0 R /ID [<00> <00>]'
    out=bytearray(b'%PDF-1.7\n');at=[]
    for n,body in enumerate(objs,1):
        at.append(len(out));out+=b'%d 0 obj\n'%n+body+b'\nendobj\n'
    xref=len(out)
    out+=b'xref\n0 %d\n0000000000 65535 f \n'%(len(objs)+1)+b''.join(b'%010d 00000 n \n'%a for a in at)
    out+=f'trailer\n<< /Size {len(objs)+1} /Root 1 0 R {extra} >>\nstartxref\n{xref}\n%%EOF\n'.encode()
    return bytes(out)

# The update check asks GitHub, which may refuse, and a fourth question at once is refused here. No font of the test's Korean is installed everywhere, and pdf.js
# tells how it tries to repair the broken file and to open the locked one.
# The last ones: pdf.js gave up a page that was scrolled past, which is drawn again when it is shown, or one that
# was still on its way when the reader was closed.
def expected(m):return any(w in m.location.get('url','') for w in ('api/update','api/ask')) or any(w in m.text for w in ('system font','Indexing all','password','Worker task was terminated','#injectLinkAnnotations: Error: `render` method must be called','Transport destroyed','pdfPage is not loaded'))

paper=pdf([['A study of efficient ma-','chine learning','[3 쪽으로]'],['연구 방법: 무작위 시드를 고정하고 다섯 번 반복한다.','Results were reproduced on two machines.'],
    ['3 쪽의 실험 결과']]+[[f'page {n}','연구 노트'] for n in range(4,9)],outline=[('서론',1),('실험',3),('부록',7)],link=3)
twice=pdf([['We align the traces.','Results were stable.','We align the traces.','A *star* and a_b.','The last line of the page.'],['The first line of the next page.','We align the traces.','도식이 간단하다.']])
# Odd and even pages with margins of their own. The fifth, which is among those measured, has a stamp up the side,
# as arXiv writes one, and a mark far out.
margins=pdf([[f'{n}.{k} The quick brown fox jumps over the lazy dog and runs away' for k in range(44)] for n in range(1,9)],starts=(80,120),
  extra=[b'']*4+[b'BT /F1 14 Tf 0 1 -1 0 30 200 Tm (arXiv:0000.00000v1 1 Jan 2000) Tj ET\nBT /F1 14 Tf 8 40 Td (x) Tj ET\n'])
# Far from its start this one has a wider text, and then a page on its side.
mixed=pdf([[f'{n}.{k} The quick brown fox jumps over the lazy dog and runs' for k in range(29)] for n in range(1,9)]+[['9.0 '+'A table that is wider than the text around it '*2],['']*12+['10.0 A page on its side']],starts=(100,)*8+(20,100),sizes={10:'842 595'})
# Two columns with narrow margins, as most papers have, in small letters. Sentences end and begin within the lines.
dense=['The cost of a table grows with','the square of its length. A window','keeps it small. Each word sees only','those near it, and so the table has','as many rows as before but few','columns. Layers carry the rest on.']
columns=lambda **more:pdf([[]],extra=[b''.join(b'BT /F1 9.2 Tf %d %d Td 1.9 Tw (%s) Tj ET\n'%(x,720-11*j,(dense*9)[j].encode()) for x in (44,400) for j in range(54))],**more)
narrow=columns();cropped=columns(sizes={1:'595 842] /CropBox [20 0 575 842'}) # which shows a part of its page
sentences=['The cost of a table grows with the square of its length.','A window keeps it small.','Each word sees only those near it, and so the table has as many rows as before but few columns.','Layers carry the rest on.']
# A title and a figure over both columns, which have little between them, and a link in the right one
between=pdf([[],[]],link=2,extra=[b'BT /F1 20 Tf 150 780 Td (A Title over Both of the Columns) Tj ET\n0.2 0.6 0.5 rg 80 640 440 100 re f 0 g\n'+b''.join(b'BT /F1 14 Tf %d %d Td (%s) Tj ET\n'%(x,610-17*j,(dense*6)[j].encode() if x<312 or j else b'See https://example.org/tables') for x in (80,312) for j in range(32)),b'']).replace(b'[60 600 300 630] /Border',b'[312 600 500 630]/Border')
big=pdf([[f'Section {n}','연구 결과를 정리한 쪽'] for n in range(1,301)],pad=40000)

# A stand-in for Claude Code. It keeps what it was sent, reads through the server that Dayfolio gives it, and waits when
# it is asked to.
claude=r'''
import json,os,subprocess,sys,time
here=os.path.dirname(os.path.abspath(sys.argv[0]));prompt=sys.stdin.read()
with open(here+'/prompts','a') as f:f.write(json.dumps(prompt)+'\n')
def out(v):print(json.dumps(v),flush=True)
def say(t):out({'type':'stream_event','event':{'type':'content_block_delta','delta':{'type':'text_delta','text':t}}})
out({'type':'system','subtype':'init','session_id':'fake-session'})
if '기다려' in prompt.splitlines()[-1]:
  say('기다리는 중')
  while not os.path.exists(here+'/go'):time.sleep(.05)
  say(' 끝')
elif '\nSOURCE\n' in prompt:
  assert '--- p. 8 of 8 ---' in prompt and '--- p. 2 of 8 ---' in prompt
  say('**연구 방법** 【p. 2|연구 방법: 무작위 시드를 고정하고 다섯 번 반복한다.】')
elif '--mcp-config' not in sys.argv:
  if '--- the passage ---' in prompt:say('옮긴 구절: '+prompt.split('--- the passage ---\n')[1].strip())
  else:say('# 번역\n\n'+prompt.split('--- the page ---\n')[1].splitlines()[0]+' **옮김**\n\n정렬[alignment]은 [12]와 등[18]을 따라 D_{ℤ,x^{2}}로 한다. 앞선 연구[Kim et al., 2023] `a[b]`\n\n*¹ 각주[note]의 *p*값*')
else:
  c=json.load(open(sys.argv[sys.argv.index('--mcp-config')+1]))['mcpServers']['dayfolio']
  calls=[('tools/list',{}),('tools/call',{'name':'read_pages','arguments':{'from':1,'to':2}}),('tools/call',{'name':'search_paper','arguments':{'query':'실험 결과'}})]
  got=[json.loads(x)['result'] for x in subprocess.check_output([c['command'],*c['args']],input=''.join(json.dumps({'id':i,'method':m,'params':v})+'\n' for i,(m,v) in enumerate(calls)).encode()).splitlines()]
  for _,v in calls[1:]:out({'type':'assistant','message':{'content':[{'type':'tool_use','name':'mcp__dayfolio__'+v['name'],'input':v['arguments']}]}})
  text=[x['content'][0]['text'] for x in got[1:]]
  say('도구: '+', '.join(t['name'] for t in got[0]['tools'])+'\n\n**'+text[0].split('--- p. 2 of 8 ---\n')[1].splitlines()[0]+' 10^{3}** (p. 2)\n\n- '+text[1].strip()+' (p. 3, p. 8)\n- 없는 쪽 (p. 90) `(p. 1)` <img src=x onerror=alert(1)> [링크](javascript:alert(1))')
out({'type':'result','subtype':'success','is_error':False,'result':''})
'''

with tempfile.TemporaryDirectory() as tmp,sync_playwright() as api:
  tmp=Path(tmp);files={'paper.pdf':paper,'big.pdf':big,'twice.pdf':twice,'margins.pdf':margins,'mixed.pdf':mixed,'broken.pdf':b'%PDF-1.7\nnot a paper',
  'hollow.pdf':b'%PDF-1.7\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n','scan.pdf':pdf([[],[]]),'locked.pdf':pdf([['secret']],locked=True)}
  for name,data in files.items():(tmp/name).write_bytes(data)
  bin=tmp/'bin';bin.mkdir();(bin/'claude').write_text('#!'+sys.executable+claude);(bin/'claude').chmod(0o700)
  app=subprocess.Popen([os.environ['DAYFOLIO_BIN'],'--no-open'],env={**os.environ,'DAYFOLIO_HOME':str(tmp/'data'),'PATH':str(bin)+os.pathsep+os.environ['PATH']},stdout=subprocess.PIPE)
  try:
    webkit=os.environ.get('BROWSER_ENGINE')=='webkit'
    browser=api.webkit.launch() if webkit else api.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--no-zygote','--disable-dev-shm-usage'])
    p=browser.new_page(viewport=dict(width=1280,height=860),locale='ko-KR',device_scale_factor=2);p.set_default_timeout(16000)
    # The WebKit of macOS 15, in which the app runs, lacks this. That of the test has it.
    p.add_init_script('delete ReadableStream.prototype[Symbol.asyncIterator]')
    # Safari tells that it measures again in the next frame when the window gets narrow at once.
    errors=[];p.on('pageerror',lambda e:'ResizeObserver loop' in str(e) or errors.append(str(e)));p.on('console',lambda m:(m.type=='error' or 'Warning:' in m.text) and not expected(m) and errors.append(m.text))
    requests=[];p.on('request',lambda r:requests.append(r.url));dialogs=[];p.on('dialog',lambda d:(dialogs.append(d.message),d.dismiss()))
    p.goto(app.stdout.readline().decode().strip());p.locator('#work .cm-content').wait_for()
    def shot(name):
      if os.getenv('SHOTS'):p.screenshot(path=f"{os.environ['SHOTS']}/{name}.png")
    def until(js,arg=None):
      for _ in range(150):
        if p.evaluate(js,arg):return
        p.wait_for_timeout(100)
      raise AssertionError((js,arg))
    # A worker ends once it has answered what it was asked, which takes a slow computer seconds after a leap through many pages.
    workers=lambda n:(until('true'),[p.wait_for_timeout(100) for _ in range(200) if len(p.workers)!=n],len(p.workers)==n)[-1]
    p.set_input_files('#files',[str(tmp/n) for n in files]);until('draft.files.length===9&&saved===version');p.locator('.lock').wait_for(state='detached')
    p.evaluate("savePrefs({dayFiles:true})") # the day's files stay unfolded through what follows
    line=lambda name:p.locator('#book .fileline a.grow',has_text=name)
    reader=p.locator('#pdfReader');card=p.locator('#pdfPeek')
    assert not any('pdfjs' in u for u in requests),'pdf.js loads with the first PDF only'

    # A pointer that only passes over shows nothing.
    line('paper.pdf').scroll_into_view_if_needed();at=line('paper.pdf').bounding_box()
    for _ in range(5):
      t=time.time();p.mouse.move(at['x']+20,at['y']+8);p.mouse.move(5,5);quick=time.time()-t<.3;p.wait_for_timeout(600)
      if quick:break # a slow computer can take so long to move away that the card is right to come
    assert card.count()==0 and workers(0)
    line('paper.pdf').hover();card.locator('canvas').wait_for();assert '8쪽' in card.inner_text() and '1 / 8' in card.inner_text()
    card.locator('.on').click();until("$('.pdfPeekAt').textContent==='2 / 8'");card.locator('canvas').hover();p.mouse.wheel(0,120);until("$('.pdfPeekAt').textContent==='3 / 8'")
    shot('hover');p.mouse.move(5,5);card.wait_for(state='detached');assert workers(0),p.workers
    # Typing goes on and ends the card.
    p.click('#work .cm-content');line('paper.pdf').hover();card.wait_for();p.keyboard.type('메모');assert card.count()==0 and p.evaluate("$('#work').value")=='메모',(card.count(),p.evaluate("$('#work').value"))

    # The keyboard gets the same card (WebKit's Tab passes links by), and leaving it takes the card away.
    if not webkit:
      line('paper.pdf').focus();p.keyboard.press('Shift+Tab');p.keyboard.press('Tab');card.locator('canvas').wait_for();p.keyboard.press('Tab');card.wait_for(state='detached');assert workers(0)

    if not webkit:
      line('paper.pdf').focus();p.keyboard.press('Shift+Tab');p.keyboard.press('Tab');p.keyboard.press('Enter');p.locator('#pdfReader .textLayer span').first.wait_for()
      p.keyboard.press('Escape');p.wait_for_timeout(700);assert reader.count()==0 and card.count()==0 and workers(0)
    # A search typed while the file is still on its way, and a file with no first page.
    p.evaluate("()=>{window.realSource=pdfSource;pdfSource=async(...a)=>{await new Promise(r=>setTimeout(r,800));return realSource(...a)}}")
    line('paper.pdf').click();p.keyboard.press('ControlOrMeta+f');reader.locator('.pdfFind input').fill('연구');until("/\\d+ \\/ 6$/.test($('.pdfFound').textContent)");p.evaluate('()=>{pdfSource=realSource}')
    reader.locator('.pdfPage').fill('1');reader.locator('.pdfPage').press('Enter');until("$('.pdfPage').value==='1'")
    reader.locator('.pdfClose').click()

    # The reader, beside the day.
    t=time.time();line('paper.pdf').click();p.locator('#pdfReader .page[data-page-number="1"] .textLayer span').first.wait_for();first=time.time()-t
    assert p.evaluate("document.body.classList.contains('pdfSplit')") and p.locator('#book').is_visible() and not p.locator('.board').is_visible()
    until("$('.pdfCount').textContent==='/ 8'")
    assert p.evaluate("document.querySelector('.pdfScroll .page').getBoundingClientRect().width<=$('.pdfScroll').clientWidth");assert workers(1)
    field=reader.locator('.pdfPage');number=lambda n:until("n=>$('.pdfPage').value===String(n)",n)
    field.fill('5');field.press('Enter');number(5);p.locator('.page[data-page-number="5"] canvas').first.wait_for()
    scale=lambda:int(reader.locator('.pdfScale').inner_text()[:-1])
    def choose_scale(name):reader.locator('.pdfScale').click();p.locator('.modal.menu [data-scale]',has_text=name).click()
    # Saving the page leaves a zoom that waits to be saved alone.
    assert p.evaluate("async()=>{prefs.zoom=1.3;pdfRemember();await new Promise(r=>setTimeout(r,500));const z=prefs.zoom;delete prefs.zoom;return z}")==1.3
    fit=scale();reader.locator('.pdfZoom .in').click();until("s=>parseInt($('.pdfScale').textContent)>s",fit);choose_scale('창 너비에 맞추기');until("s=>parseInt($('.pdfScale').textContent)===s",fit)
    p.locator('.pdfScroll').focus();p.keyboard.press('ControlOrMeta+=');until("s=>parseInt($('.pdfScale').textContent)>s",fit);p.keyboard.press('ControlOrMeta+0');until("s=>parseInt($('.pdfScale').textContent)===s",fit)
    p.evaluate("$('.pdfScroll').dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-60,bubbles:true,cancelable:true,clientX:300,clientY:400}))");until("s=>parseInt($('.pdfScale').textContent)>s",fit);choose_scale('창 너비에 맞추기')
    assert not p.evaluate('prefs.zoom'),'the app keeps its own size'
    # Outline, thumbnails, and a link inside the paper.
    reader.locator('.pdfSideBtn').click();p.locator('.pdfThumb canvas').first.wait_for();shot('thumbs')
    reader.locator('[data-tab=outline]').click();assert p.locator('.pdfOutline button').all_inner_texts()==['서론','실험','부록']
    p.locator('.pdfOutline button',has_text='부록').click();number(7);p.locator('.pdfOutline button',has_text='서론').click();number(1);shot('outline')
    reader.locator('.pdfSideBtn').click();p.locator('.page[data-page-number="1"] .linkAnnotation a').click();number(3);assert len(p.context.pages)==1
    # The page field stays small, on the line of the buttons beside it.
    def toolbar():
      w,off=p.evaluate("(()=>{const a=$('.pdfPage').getBoundingClientRect(),b=$('.pdfFindBtn').getBoundingClientRect();return [a.width,Math.abs(a.top+a.bottom-b.top-b.bottom)/2]})()")
      assert w<=46 and off<=1.5,(w,off)
    toolbar()
    # Search.
    p.locator('.page[data-page-number="3"] .textLayer span').first.wait_for();p.wait_for_timeout(300)
    p.keyboard.press('ControlOrMeta+f');find=reader.locator('.pdfFind input');assert find.evaluate('e=>e===document.activeElement')
    find.fill('연구');until("/^\\d+ \\/ 6$/.test($('.pdfFound').textContent)");at=reader.locator('.pdfFound').inner_text();find.press('Enter');until("t=>$('.pdfFound').textContent!==t",at)
    p.locator('.textLayer .highlight').first.wait_for();shot('find');toolbar();find.fill('없는말');until("$('.pdfFound').textContent==='결과 없음'");find.press('Escape');assert not reader.locator('.pdfFind').is_visible() and reader.count()==1

    # A passage becomes a quote in the journal, with a link back.
    field.fill('1');field.press('Enter');number(1);p.locator('.page[data-page-number="1"] .textLayer span').first.wait_for()
    choose="""([page,a,b])=>{const s=[...document.querySelectorAll(`.page[data-page-number="${page}"] .textLayer span`)],r=document.createRange();
      r.setStart(s.find(e=>e.textContent.startsWith(a)).firstChild,0);const end=s.find(e=>e.textContent.startsWith(b)).firstChild;r.setEnd(end,end.length);
      document.querySelector('.pdfScroll').focus();getSelection().removeAllRanges();getSelection().addRange(r);document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}))}"""
    p.click('#learn .cm-content')
    p.evaluate(choose,[1,'A study','chine']);p.locator('.pdfSel').wait_for();assert p.evaluate('pdfSelected().text')=='A study of efficient machine learning';shot('select')
    # Its buttons stand in one line. The style of another part of the app must not reach them by the name of a class.
    row=p.evaluate("[...$$('.pdfSel button:not([hidden])')].map(b=>b.getBoundingClientRect()).map(r=>[r.top,r.height].join())");assert len(row)>7 and len(set(row))==1,row
    # Such a rule makes the browser look at every word of the page after each change anywhere.
    slow=p.evaluate("()=>{const out=[],walk=l=>{for(const r of l)r.selectorText?r.selectorText.includes(':has(')&&r.selectorText.split(/,(?![^(]*\\))/).some(s=>s.includes(':has(')&&/(^|[ >+~])span(:[\\w-]+)*$/.test(s.trim()))&&out.push(r.selectorText):r.cssRules&&walk(r.cssRules)};for(const s of document.styleSheets)walk(s.cssRules);return out}");assert not slow,slow
    # The keys of the bar, named in its buttons, press them.
    assert p.locator('.pdfSel .quote').get_attribute('title').endswith('(Q)') and p.locator('.pdfSel .box').get_attribute('title').endswith('(B)')
    p.keyboard.press('q');until('saved===version')
    assert not p.evaluate("$('#learn').value").startswith('q')
    sha=hashlib.sha256(paper).hexdigest()[:12]
    want=f'> A study of efficient machine learning\n> [paper.pdf 1쪽](#pdf-{sha}-1)\n';got=p.evaluate("$('#learn').value");assert got==want,(got,want,errors)
    p.locator('.pdfMarks i').first.wait_for();assert p.locator('.pdfMarks i').count()>=2
    # Without selected words [ and ] turn the pages, and Shift with an arrow goes through what stands beside the paper.
    p.evaluate("()=>{getSelection().removeAllRanges();pdfSelection();$('.pdfScroll').focus()}")
    p.keyboard.press(']');number(2);p.keyboard.press('BracketLeft');number(1)
    day=p.evaluate('selected')
    for key,tab in (('Right','notes'),('Right','ask')):p.keyboard.press('Shift+Arrow'+key);until('t=>reader.tab===t',tab)
    p.locator('.pdfScroll').focus()
    for key,tab in (('Left','notes'),('Left','')):p.keyboard.press('Shift+Arrow'+key);until('t=>reader.tab===t',tab)
    assert p.evaluate('selected')==day
    # With words selected Shift and an arrow belong to the selection.
    p.evaluate(choose,[1,'A study','chine']);p.keyboard.press('Shift+ArrowRight');p.wait_for_timeout(200);assert p.evaluate('reader.tab')==''
    # A new drag starts on a clear page, and Escape puts the toolbar away for good.
    p.evaluate(choose,[1,'A study','chine']);p.locator('.pdfSel').wait_for()
    p.locator('.pdfScroll').dispatch_event('mousedown');assert not p.locator('.pdfSel').is_visible()
    p.locator('.pdfScroll').dispatch_event('mouseup');p.locator('.pdfSel').wait_for();p.locator('.pdfScroll').focus();p.keyboard.press('Escape');p.wait_for_timeout(200);assert not p.locator('.pdfSel').is_visible() and reader.count()==1
    # A word that has another hyphen keeps the one at the line's end.
    assert p.evaluate("pdfClean('a ma-\\nchine of the state-\\nof-the-art, state-of-\\nthe-art')")=='a machine of the state-of-the-art, state-of-the-art'
    # A notice does not lie over the toolbar.
    assert p.evaluate("toast('알림');$('#toasts').getBoundingClientRect().top>innerHeight/2")

    # The next one goes where the cursor was last, in the other field too.
    p.click('#work .cm-content');p.keyboard.press('ControlOrMeta+End');field.fill('2');field.press('Enter');number(2);p.locator('.page[data-page-number="2"] .textLayer span').first.wait_for()
    p.evaluate(choose,[2,'연구','반복한다']);p.locator('.pdfSel .quote').click();until('saved===version')
    work=p.evaluate("$('#work').value");assert work==f'메모\n\n> 연구 방법: 무작위 시드를 고정하고 다섯 번 반복한다.\n> [paper.pdf 2쪽](#pdf-{sha}-2)\n',work
    p.locator('.page[data-page-number="2"] .pdfMarks i').first.wait_for();shot('quote');toolbar()
    assert p.locator('#learn .mdA').inner_text()=='paper.pdf 1쪽'
    # A quote goes after code and tables, not into them, and into no box of another day.
    for block in ('```\ncode\n```','| a |\n|---|\n| 1 |'):
      p.evaluate("t=>{const e=$('#work');e.value=t;e.view.dispatch({selection:{anchor:t.indexOf('\\n')+1}});e.dispatchEvent(new Event('input',{bubbles:true}));e.focus()}",block)
      p.evaluate(choose,[2,'연구','반복한다']);p.locator('.pdfSel .quote').click()
      assert p.evaluate("$('#work').value").startswith(block+'\n\n> 연구 방법'),p.evaluate("[$('#work').value,$('#learn').value,pdfField&&pdfField.id]")
    # The page drawn anew, as after choosing projects or a change from elsewhere, keeps the box.
    p.evaluate("()=>{const e=$('#work');e.value='처음';e.dispatchEvent(new Event('input',{bubbles:true}));e.focus();drawBook()}")
    for drawn in ('','draft.work+=" 그리고";'):
      p.evaluate("()=>{"+drawn+"drawBook()}");p.evaluate(choose,[2,'연구','반복한다']);p.locator('.pdfSel .quote').click()
      assert p.evaluate("$('#work').value").count('> 연구 방법')==(2 if drawn else 1),p.evaluate("[$('#work').value,$('#learn').value]")
    today=p.evaluate('selected');p.evaluate('d=>goDate(d)',p.evaluate('offset(selected,-1)'));p.locator('#work .cm-content').wait_for()
    p.evaluate("()=>{for(const [id,v] of [['#work','첫째\\n둘째'],['#learn','배움']]){const e=$(id);e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}}")
    p.evaluate(choose,[2,'연구','반복한다']);p.locator('.pdfSel .quote').click()
    assert p.evaluate("$('#work').value")=='첫째\n둘째' and p.evaluate("$('#learn').value").startswith('배움\n\n> ')
    p.evaluate("()=>{for(const id of ['#work','#learn']){const e=$(id);e.value='';e.dispatchEvent(new Event('input',{bubbles:true}))}}");until('saved===version');p.evaluate('d=>goDate(d)',today)
    p.evaluate("([s])=>{const e=$('#work');e.value=`메모\\n\\n> 연구 방법: 무작위 시드를 고정하고 다섯 번 반복한다.\\n> [paper.pdf 2쪽](#pdf-${s}-2)\\n`;e.dispatchEvent(new Event('input',{bubbles:true}))}",[sha]);until('saved===version')
    # A further section takes a quote as well, and its passage lights up.
    p.evaluate("async()=>{await run(async()=>{addPart(draft,'memo').title='인용 메모';mark();drawBook()})}");p.locator('#part-memo .cm-content').click()
    field.fill('2');field.press('Enter');number(2);p.locator('.page[data-page-number="2"] .textLayer span').first.wait_for();p.locator('#part-memo .cm-content').click()
    p.evaluate(choose,[2,'Results','Results']);p.locator('.pdfSel .quote').click();until('saved===version')
    memo=p.evaluate("textOf(draft,'memo')");assert memo.startswith('> Results were reproduced'),memo
    until("pdfQuotes('"+sha+"').length===3");p.evaluate("()=>{setText(draft,'memo','');$('#part-memo').value='';mark()}");until('saved===version')
    # The item that takes quotes can be chosen, and stays chosen.
    p.click('#work .cm-content');p.evaluate(choose,[2,'Results','Results']);p.locator('.pdfSel .quoteTo').click()
    # The passage and its bar stay while the menu is open, and when it is closed beside it.
    kept=lambda:p.locator('.pdfSel').is_visible() and p.evaluate("getSelection().toString()").startswith('Results were');p.wait_for_timeout(100);assert kept();p.mouse.click(300,400);p.locator('#overlay .modal').wait_for(state='detached');p.wait_for_timeout(100);assert kept()
    p.locator('.pdfSel .quoteTo').click();p.locator('[data-to="learn"]').click();until('saved===version')
    p.click('#work .cm-content');p.evaluate(choose,[2,'Results','Results']);p.locator('.pdfSel .quote').click();until('saved===version')
    assert p.evaluate("$('#learn').value.split('> Results were').length")==3 and 'Results were' not in p.evaluate("$('#work').value")
    p.evaluate(choose,[2,'Results','Results']);p.locator('.pdfSel .quoteTo').click();assert p.locator('[data-to="learn"]').get_attribute('aria-pressed')=='true';p.locator('[data-to=""]').click()
    p.evaluate("s=>{prefs.quoteTo='';const e=$('#learn');e.value=s;e.dispatchEvent(new Event('input',{bubbles:true}))}",want)
    until('saved===version')
    # Closing ends the worker, and the paper opens again where it was left.
    reader.locator('.pdfClose').click();assert reader.count()==0 and workers(0),p.workers
    until(f"prefs.pdfPages?.['{sha}']===2");line('paper.pdf').click();number(2);p.keyboard.press('Escape');assert reader.count()==0
    # The link in the note leads to the page, with the passage marked.
    p.locator('#learn .mdA').click();number(1);p.locator('.page[data-page-number="1"] .pdfMarks i.hot').first.wait_for();shot('jump')
    # The same from the keyboard, with the cursor on the line of the link.
    p.keyboard.press('Escape');reader.locator('.pdfClose').click() if reader.count() else None
    p.evaluate("()=>{const e=$('#learn');e.view.dispatch({selection:{anchor:e.value.indexOf('[paper')}});e.focus()}");p.keyboard.press('ControlOrMeta+Enter');number(1);p.locator('.page[data-page-number="1"] .pdfMarks i.hot').first.wait_for()
    # A link in a post being written stays where it is.
    p.evaluate("s=>{modal('글',`<md-text id=\"postText\" value=\"[a](#pdf-${s}-3)\"></md-text>`)}",sha);assert p.evaluate("$('#pdfReader').inert")
    p.locator('#postText .mdA').click();assert p.locator('#postText').count()==1;p.evaluate('closeModal()');assert not p.evaluate("$('#pdfReader').inert")

    # Removing the quote removes the mark.
    p.evaluate("()=>{const e=$('#learn');e.value='';e.dispatchEvent(new Event('input',{bubbles:true}))}");until("!document.querySelector('.page[data-page-number=\"1\"] .pdfMarks')")
    assert p.evaluate("md('> 글\\n> [a.pdf 2쪽](#pdf-0123456789ab-2)')").count('href="#pdf-0123456789ab-2"')==1 and 'href' not in p.evaluate("md('[a](#pdf-x)')")
    # Another view closes the reader.
    p.evaluate("goView('stats')");reader.wait_for(state='detached');p.evaluate("goView('home')")

    # Half a screen and narrower: the paper covers the page, and one button goes to the notes and back.
    for width in (640,480):
      p.set_viewport_size(dict(width=width,height=800));line('paper.pdf').click();p.locator('#pdfReader .textLayer span').first.wait_for()
      assert p.evaluate('r=>{const b=$("#pdfReader").getBoundingClientRect();return b.left===0&&b.width>=r-20}',width)
      assert p.evaluate("[...document.querySelectorAll('.pdfBar button, .pdfBar input')].every(e=>!e.offsetWidth||e.getBoundingClientRect().right<=$('#pdfReader').getBoundingClientRect().right)")
      shot(f'narrow{width}');toolbar();assert p.evaluate("$('#main').inert")
      for _ in range(14):p.keyboard.press('Tab');assert not p.evaluate("!!document.activeElement.closest('#main')")
      reader.locator('.pdfNotes').click();assert not reader.is_visible();p.click('#work .cm-content');p.keyboard.type(' 좁게');shot(f'notes{width}')
      p.click('#pdfBack');assert reader.is_visible() and not p.locator('#pdfBack').is_visible()
      reader.locator('.pdfSideBtn').click();p.locator('.pdfThumb canvas').first.wait_for();shot(f'side{width}');reader.locator('.pdfClose').click()
    p.set_viewport_size(dict(width=1280,height=860));assert '좁게' in p.evaluate("$('#work').value")

    # The archive uses the same reader over its page.
    p.evaluate("goView('archive')");p.locator('#archive a.grow',has_text='paper.pdf').click();p.locator('#pdfReader:not(.cover).listed .textLayer span').first.wait_for();assert p.locator('.noteCount').is_visible();shot('archive')
    reader.locator('.pdfMore').click();assert p.locator('.modal.menu [data-pdf]').count()==3;shot('more');p.keyboard.press('Escape');assert reader.count()==1
    # From there the paper goes along to the day.
    p.locator('.besideTabs [data-beside=day]').click();p.locator('#pdfReader:not(.listed) .textLayer span').first.wait_for();assert p.evaluate('view')=='home' and not p.evaluate("$('#main').inert");reader.locator('.pdfClose').click()

    for name,words in (('broken.pdf','손상'),('hollow.pdf','손상'),('locked.pdf','암호')):
      line(name).click();p.locator('.pdfState.failed').wait_for();assert words in p.locator('.pdfState').inner_text(),p.locator('.pdfState').inner_text()
      assert p.locator('.pdfState button').inner_text()=='다른 앱으로 열기';shot(name[:-4]);reader.locator('.pdfClose').click()

    # Notes. The paper is read on a day that it is not attached to yet.
    p.set_viewport_size(dict(width=1440,height=900));sha=hashlib.sha256(twice).hexdigest()[:12];today=p.evaluate('selected');day=p.evaluate('offset(selected,-3)')
    line('twice.pdf').click();p.locator('.page[data-page-number="1"] .textLayer span').first.wait_for();p.evaluate('d=>goDate(d)',day);p.locator('#work .cm-content').wait_for()
    pick="""([page,k,a,to,b])=>{const at=(page,k,a)=>[...document.querySelectorAll(`.page[data-page-number="${page}"] .textLayer span`)].filter(e=>e.textContent.startsWith(a))[k].firstChild,r=document.createRange();
      r.setStart(at(page,k,a),0);const end=at(to||page,b?0:k,b||a);r.setEnd(end,end.length);end.parentElement.scrollIntoView({block:'center'});
      document.querySelector('.pdfScroll').focus();getSelection().removeAllRanges();getSelection().addRange(r);document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}))}"""
    bar=p.locator('.pdfSel');note=p.locator('.noteCard');rows=p.locator('.noteList .noteRow')
    written=lambda d=day:(until('saved===version'),p.evaluate("async d=>((await api('status')).state.entries[d]?.parts||[]).filter(onPaper).map(p=>[p.title,p.text])",d))[1]
    spot=lambda t,page=1:f'> {t}\n> [twice.pdf {page}쪽](#pdf-{sha}-{page}'
    # The second of the same words on the page is marked at once, and the day gets the paper.
    p.evaluate(pick,[1,1,'We align']);bar.locator('.mark').wait_for();assert bar.locator('button:visible').all_inner_texts()==['상자','취소선','형광펜','가리기','질문','번역','인용','','목차표','복사'];bar.locator('.mark').click()
    assert written()==[['핵심',spot('We align the traces.')+'-2)']],written()
    where=p.evaluate("['.pdfMarks [data-note]'].concat([0,2].map(i=>`.page[data-page-number='1'] .textLayer span:nth-of-type(${i+1})`)).map(s=>$(s).getBoundingClientRect().top)");assert where[0]-where[1]>20,where
    # It is as wide as its words, whatever fonts stand for those of the paper.
    wide=p.evaluate("(async()=>{const pg=await reader.doc.getPage(1),{items}=await pg.getTextContent();return $('.pdfMarks [data-note]').getBoundingClientRect().width/$('.page').clientWidth*pg.view[2]/items.find(i=>i.str.startsWith('We align')).width})()");assert .98<wide<1.03,wide
    until("entry(selected).files?.[0]?.name==='twice.pdf'&&draft.files.length===1&&$('#book .fileline')");assert note.count()==0
    # A click on what is marked opens a card for a note. A key that belongs to the input method does not close it.
    mark_note=lambda:(bar.locator('.mark').click(),until('saved===version'),p.evaluate("editNote([...document.querySelectorAll('.pdfMarks [data-note]')].at(-1).dataset.note)"),note.wait_for())
    p.evaluate(pick,[1,0,'A *star*']);mark_note();p.keyboard.type('첫 줄\n- [ ] 확인');note.locator('[data-label="질문"]').click()
    want=['질문',spot('A \\*star\\* and a_b.')+')\n\n첫 줄\n- [ ] 확인'];assert written()[1]==want,written()
    p.locator('.noteSign').wait_for();assert '첫 줄' in p.locator('.noteSign').get_attribute('title');shot('note')
    note.locator('.cm-content').click();p.evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',keyCode:229,bubbles:true}))");assert note.count()==1
    p.keyboard.press('Escape');note.wait_for(state='detached');assert reader.count()==1
    # What goes on over the end of a page stays out. The same passage is not marked twice.
    for _ in range(2):p.evaluate(pick,[1,0,'The last',2,'The first']);bar.locator('.mark').click()
    assert [x[1] for x in written()[2:]]==[spot('The last line of the page.')+')'],written();p.keyboard.press('Escape')
    # A click on a mark opens its note, and one beside it closes it.
    p.evaluate("$('.pdfScroll').scrollTop=0");hit=p.locator('.pdfMarks [data-note]').first.bounding_box();p.mouse.click(hit['x']+30,hit['y']+6);note.wait_for();assert note.locator('[aria-pressed=true]').inner_text()=='핵심' and p.evaluate("$('.noteCard md-text').contains(document.activeElement)")
    p.mouse.click(hit['x']+30,hit['y']+400);note.wait_for(state='detached')
    # What is shown of the notes, and what they stay out of.
    p.click('#book .banner .icon');assert p.locator('.modal.menu').count()==1;p.keyboard.press('Escape')
    assert '논문 주석 3개' in p.locator('.dayFiles summary').inner_text() and p.locator('#dayNotes .paperRow').all_inner_texts()[0].split('\n')[-1].strip()=='주석 3개';p.locator('#dayNotes').scroll_into_view_if_needed();shot('daynotes')
    full,week,out,shared=p.evaluate("d=>[dailyText(d),weeklyText([d]),dailyText(d,1,false),journalText(d)]",day)
    assert '## 논문 주석\n\n### twice.pdf\n\n**핵심** · 1쪽\n\n> We align the traces.' in full and '첫 줄' in full and '#pdf-' not in full,full
    assert not any(w in t for t in (week,out,shared) for w in ('We align','첫 줄','질문**')),(week,out,shared)
    assert p.evaluate("[dayTexts().length,openTodos().filter(t=>t.text==='확인').length,$$('#book [data-a=title]').length]")==[2,0,4]
    p.evaluate("()=>{openSearch();$('#search').value='첫 줄';searchResults('첫 줄')}");assert p.locator('#found .entryLine').count()==1;p.keyboard.press('Escape')
    p.evaluate("addSectionMenu($('#book [data-a=addsection]'))");assert p.locator('.modal [data-a=parton]').count()==0;p.keyboard.press('Escape')

    # The list beside the paper has the notes of all days. One of another day is changed there, together with what
    # another window changed on it.
    p.evaluate('d=>goDate(d)',today);p.evaluate(pick,[2,0,'도식이',None,'간단']);mark_note();p.keyboard.type('오늘 쓴 것');until('saved===version');p.keyboard.press('Escape')
    p.locator('.besideTabs [data-beside=notes]').click();assert rows.count()==4 and p.locator('.noteCount').inner_text()=='주석 4개' and p.evaluate("$('#main').inert");shot('list')
    order=p.locator('.noteList .notePassage').all_inner_texts();assert order==['We align the traces.','A *star* and a_b.','The last line of the page.','도식이 간단하다.'],order
    before=written(today);was=p.evaluate('d=>entry(d).parts',day);rows.nth(0).click();note.wait_for();until("$('.pdfPage').value==='1'")
    assert p.evaluate("d=>api('save',{date:d,entry:{...entry(d),parts:entry(d).parts.map((p,i)=>i?p:{...p,title:'방법',text:p.text+'\\n\\n다른 창의 댓글'})},base:entry(d)}).then(r=>(state=r.state,1))",day)
    note.locator('.cm-content').click();p.keyboard.type('다른 날의 댓글');p.wait_for_timeout(400)
    got=written();assert got[0][0]=='방법' and got[0][1].startswith(spot('We align the traces.')+'-2)\n\n') and all(w in got[0][1] for w in ('다른 날의 댓글','다른 창의 댓글')) and got[1]==want and written(today)==before,got
    # Another window takes the comment back to what the list was drawn with: that is what the card shows then.
    elsewhere="([d,parts])=>api('save',{date:d,entry:{...entry(d),parts},base:entry(d)}).then(r=>{state=r.state;resetDraft();drawNotes();return $('.noteList .noteCard md-text').value})"
    now=p.evaluate('d=>entry(d).parts',day);note.locator('.shut').focus();until('saved===version');assert '다른' not in p.evaluate(elsewhere,[day,was]) and '다른 날의 댓글' in p.evaluate(elsewhere,[day,now]);note.locator('.cm-content').click()
    p.keyboard.press('Escape');until("$('.noteList .noteRow .tag').textContent==='방법'")
    # A label of one's own, the filter, and a jump to another page.
    rows.nth(3).click();until("$('.pdfPage').value==='2'");p.locator('.page[data-page-number="2"] .pdfMarks i.on').first.wait_for()
    note.locator('.newLabel').click();p.fill('#labelName','도식');p.keyboard.press('Enter');until("$('.noteCard [aria-pressed=true]')?.textContent==='도식'");p.keyboard.press('Escape');assert reader.count()==1
    # An open note that the filter leaves out is closed.
    rows.first.click();note.wait_for();p.locator('.noteFilter [data-label="도식"]').click();assert rows.count()==1 and note.count()==0;shot('filter');p.locator('.noteFilter [data-label=""]').click();assert rows.count()==4
    # One whose passage is not in the paper is told of, and stays.
    p.evaluate("s=>{Object.assign(addPart(draft,`note-${s}-000000000000`),{title:'핵심',text:`> 없는 문장\n> [twice.pdf 2쪽](#pdf-${s}-2)`});mark();notesChanged()}",sha)
    p.locator('.noteList > .hint',has_text='1개는 문서에서 자리를 찾지 못했습니다').wait_for();lost=rows.filter(has_text='자리를 찾지 못함');assert lost.count()==1
    # Without a comment it goes at once, with one after a question.
    lost.click();note.locator('.drop').click();until("$$('.noteList .noteRow').length===4");until('saved===version')
    rows.nth(3).click();note.locator('.drop').click();p.locator('.modal .btn.warn').click();p.locator('.modal').wait_for(state='detached');assert written(today)==[] and rows.count()==3,written(today)
    # Everything is there again after a restart, with the notes beside the paper as they were left.
    p.reload();p.locator('#work .cm-content').wait_for();p.evaluate('d=>goDate(d)',day);p.locator('#dayNotes .paperRow').click()
    note.wait_for();rows.first.click();until("$$('.noteCard').length===1&&$('.noteCard md-text').value.startsWith('첫 줄')");assert p.evaluate("$('.noteCard').closest('.noteList')&&$('.noteCard md-text').value")=='첫 줄\n- [ ] 확인';p.locator('.pdfMarks i.on').first.wait_for()
    # Half a screen: the paper has the whole width, the note lies by its passage, and the list is a sheet below.
    p.keyboard.press('Escape');p.set_viewport_size(dict(width=750,height=860));p.locator('#pdfReader.cover').wait_for();assert not p.locator('.noteList').is_visible()
    p.locator('.noteSign').first.click();note.wait_for();box=note.bounding_box();assert box['x']>=0 and box['x']+box['width']<=750 and box['y']+box['height']<=860,box;shot('note750');p.keyboard.press('Escape')
    reader.locator('.noteToggle').click();assert rows.count()==3;tall=lambda:p.evaluate("$('.paperNotes').offsetHeight");was=tall()
    p.locator('.grip.low').focus();p.keyboard.press('ArrowUp');assert tall()==was+16 and p.evaluate("$('#pdfReader').offsetWidth>=735");until("prefs.sizes?.sheet>0")
    grip=p.locator('.grip.low').bounding_box();p.mouse.move(300,grip['y']+5);p.mouse.down();p.mouse.move(300,grip['y']+65,steps=4);p.mouse.up();assert abs(tall()-was-16+60)<=2,(tall(),was);shot('sheet')
    rows.nth(1).click();note.wait_for();assert p.evaluate("!!$('.noteCard').closest('.noteList')");p.keyboard.press('Escape')
    # The bar over what is selected stays off the sheet, and Escape closes the sheet before the paper.
    p.evaluate("()=>{const b=reader.box,s=[...b.querySelectorAll('.textLayer span')].find(e=>e.textContent.startsWith('Results'));b.scrollTop+=s.getBoundingClientRect().bottom-b.getBoundingClientRect().bottom+4}");p.evaluate(pick,[1,0,'Results']);bar.wait_for()
    assert p.evaluate("$('.pdfSel').getBoundingClientRect().bottom<=reader.box.getBoundingClientRect().bottom+1");p.keyboard.press('Escape');bar.wait_for(state='hidden')
    p.keyboard.press('Escape');assert reader.count()==1 and not p.locator('.noteList').is_visible();reader.locator('.pdfClose').click()
    # Clearing the day and taking the paper off it say what becomes of the notes.
    p.click('#work .cm-content');p.keyboard.type('지울 글');p.evaluate("dayMenu($('#book .banner .icon'))");p.locator('[data-a=daydelete]').click();p.locator('.modal',has_text='주석 3개와 그 논문은 남깁니다').wait_for();p.locator('.modal .btn.warn').click()
    p.locator('.modal').wait_for(state='detached');assert len(written())==3 and p.evaluate("[entry(selected).work,entry(selected).files.length]")==['',1]
    p.locator('#book [data-a=rmfile]').click();p.locator('.modal',has_text='주석 3개는 일지에 남습니다').wait_for();p.keyboard.press('Escape')
    p.evaluate("prefs.paperTab='';savePrefs({paperTab:''})");p.set_viewport_size(dict(width=1280,height=860))
    # What is not needed is covered, or stands there in own words. The day and its report leave out what is only covered.
    line('twice.pdf').click();p.locator('.page[data-page-number="1"] .textLayer span').first.wait_for()
    p.evaluate(pick,[1,0,'Results']);bar.locator('.hide').click();note.wait_for();shot('hidden');p.keyboard.press('Escape');note.wait_for(state='detached')
    p.evaluate(pick,[2,0,'We align']);bar.locator('.hide').click();note.wait_for();p.wait_for_timeout(200);p.keyboard.type('파형을 **맞춘다**.',delay=20)
    own=p.locator('canvas.cut');own.wait_for();until("$('canvas.cut')?.getAttribute('aria-label')==='내 말 · 파형을 맞춘다.'");shot('own');p.keyboard.press('Escape');note.wait_for(state='detached')
    assert written()[3:]==[['가림',spot('Results were stable.')+')'],['내 말',spot('We align the traces.',2)+')\n\n파형을 **맞춘다**.']],written()
    over="([page,t,c])=>{const r=e=>e.getBoundingClientRect(),[s,u]=[[...document.querySelectorAll(`.page[data-page-number='${page}'] .textLayer span`)].find(e=>e.textContent===t),$(c)].map(r);return u.left<=s.left+1&&u.right>=s.right-1&&u.top<=s.top+1&&u.bottom>=s.bottom-1}"
    assert p.evaluate(over,[1,'Results were stable.','.cut.bare']) and p.evaluate(over,[2,'We align the traces.','canvas.cut'])
    full=p.evaluate('d=>dailyText(d)',day);assert '**내 말** · 2쪽' in full and '파형을 **맞춘다**.' in full and 'Results were' not in full and '논문 주석 4개' in p.locator('.dayFiles summary').inner_text(),full
    # Two changes that were put together can leave no empty line below the quote. Own words are still told from it.
    assert p.evaluate("s=>{const n=readNote('',{id:`cut-${s}-0`,title:'가림',text:`> 문장\\n> [a.pdf 1쪽](#pdf-${s}-1)\\n> 새 해석`});return [n.text,n.comment,n.label]}",sha)==['문장','> 새 해석','내 말']
    # A cell beside a shorter line of a passage stays free, and without one the lines are covered as one block.
    cells="other=>coversOf([[0,0,90,10],[0,12,40,22],[0,24,90,34]].map(([left,top,right,bottom])=>({left,top,right,bottom})),other).covers.map(c=>[c.top,c.right,c.bottom])"
    assert p.evaluate(cells,[dict(left=60,top=12,right=90,bottom=22)])==[[0,90,12],[12,40,24],[24,90,34]] and p.evaluate(cells,[])==[[0,90,34]]
    # So does the raised number of a footnote, of which the top is between the lines.
    assert p.evaluate(cells,[dict(left=41,top=8,right=46,bottom=15)])==[[0,90,10],[12,40,24],[24,90,34]]
    # The hyphen of a list goes with its words, also when it is a piece of its own, and a line may fill the page.
    assert p.evaluate('''()=>{const l=document.createElement('div');l.style.cssText='position:fixed;width:max-content';l.innerHTML='<span>before</span><br><span>-</span><span> </span><span>1.23 is the mean</span>';document.body.append(l);
      const {text,places}=pageLetters(l),{rects}=passagePieces(l,places,placeIn(text,{text:'- 1.23 is the mean'}),'- 1.23 is the mean'),[a,,b]=[...l.querySelectorAll('span')].slice(1).map(e=>e.getBoundingClientRect()),c=linesOf(rects);l.remove();return c.length===1&&Math.abs(c[0].left-a.left)<1&&Math.abs(c[0].right-b.right)<1}''')
    # The name of an attachment that is there stays, though another day has the same file under another name.
    assert p.evaluate("()=>{const was=reader.paper,day=draft.files.find(f=>f.id===was.id),f={...day,id:'other',name:'다른 이름.pdf'};state.entries['2020-01-01']={files:[f]};reader.paper=journalPaper('2020-01-01',f);const n=[paperHere().name];reader.paper={...reader.paper,id:'gone'};n.push(paperHere().name);delete state.entries['2020-01-01'];reader.paper=was;return n}")==['다른 이름.pdf','twice.pdf']
    # The copy has the marks for other programs, and pictures over what is covered. The file itself is as before.
    # It is made from an attachment that is there, also when the one that was opened is gone.
    p.evaluate("()=>{Object.assign(reader.paper,{id:'gone',url:'gone'})}");reader.locator('.pdfMore').click();p.locator('[data-pdf=copy]').click();p.locator('.modal',has_text='표시와 주석 3개, 가린 부분 1개, 내 말 1개').wait_for();shot('copy')
    with p.expect_download() as d:p.locator('.modal .btn.primary').click()
    assert unicodedata.normalize('NFC',d.value.suggested_filename)=='twice (내 주석).pdf',d.value.suggested_filename;p.locator('.modal').wait_for(state='detached')
    marks,ink=p.evaluate('''async b=>{const task=pdfLoad(await pdfLib(),{data:Uint8Array.from(atob(b),c=>c.charCodeAt(0))}),doc=await task.promise,marks=[],ink={};
      for(const n of [1,2]){const page=await doc.getPage(n),viewport=page.getViewport({scale:2}),canvas=Object.assign(document.createElement('canvas'),{width:viewport.width,height:viewport.height}),g=canvas.getContext('2d',{willReadFrequently:true});
        marks.push((await page.getAnnotations()).filter(a=>a.subtype!=='Popup').map(a=>[a.subtype,a.contentsObj?.str||'']).sort());await page.render({canvas,canvasContext:g,viewport}).promise;
        for(const i of (await page.getTextContent()).items)if(i.str){const [x,y]=viewport.convertToViewportPoint(i.transform[4],i.transform[5]),px=g.getImageData(x,y-20,i.width*2,26).data;let dark=0,green=0;for(let k=0;k<px.length;k+=4){dark+=px[k]<90&&px[k+1]<60;green+=px[k]<60&&px[k+1]>75&&px[k+1]<130}ink[n+i.str]=[dark>20,green>20]}}
      task.destroy();return [marks,ink]}''',base64.b64encode(Path(d.value.path()).read_bytes()).decode())
    assert [m[0] for m in marks[0]]==['Highlight']*3+['Stamp'] and any(m[1].startswith('[질문] 첫 줄') for m in marks[0]) and marks[1][-1]==['Stamp','파형을 맞춘다.'],marks
    assert [t for t,(dark,_) in ink.items() if not dark and t[1:].strip()]==['1Results were stable.','2We align the traces.'] and ink['2We align the traces.'][1] and not ink['1Results were stable.'][1],ink
    # Taken back at once, or after a question when own words go with it.
    p.evaluate("$('.pdfScroll').scrollTop=0");hit=p.locator('.cut.bare').bounding_box();p.mouse.click(hit['x']+30,hit['y']+6);note.wait_for();note.locator('.drop').click();assert p.locator('.cut.bare').count()==0
    own.scroll_into_view_if_needed();hit=own.bounding_box();p.mouse.click(hit['x']+30,hit['y']+6);note.wait_for();note.locator('.drop').click();p.locator('.modal',has_text='내 말은 삭제합니다').wait_for();p.locator('.modal .btn.warn').click();p.locator('.modal').wait_for(state='detached')
    assert len(written())==3 and p.locator('.cut').count()==0;p.evaluate('d=>goDate(d)',today)

    # Questions about a paper: closed by the lock of outside connections, they begin with the terms, and with the passage that was chosen.
    if os.name!='nt':
      told=lambda:[json.loads(x) for x in (bin/'prompts').read_text().splitlines()]
      ask=p.locator('#askText');answers=p.locator('.paperAsk .msg.reply');chats=lambda:p.locator('[data-ai=talks]').click();talks=p.locator('.talkList .talk');asked=p.locator('.askCard');cards=lambda:list((tmp/'data/assistant/papers'/hashlib.sha256(paper).hexdigest()[:12]).glob('temp-*.json'))
      def send(text):ask.fill(text);ask.press('Enter')
      sha=hashlib.sha256(paper).hexdigest()[:12];line('paper.pdf').click();until('reader.viewer?.pagesCount');field.fill('2');field.press('Enter');p.locator('.page[data-page-number="2"] .textLayer span').first.wait_for()
      p.evaluate(pick,[2,0,'연구',None,'반복한다']);bar.locator('.ask').click();asked.filter(has_text='외부 연동이 잠겨 있습니다').wait_for()
      # It is unlocked on the spot, with the paper and the passage still there. The keys stay in the card, and the day no longer says that a PPT is not sent.
      until('talksOf(reader.paper.sha).info') # which draws the card again
      p.evaluate("()=>{syncLinks=async()=>{app.slack={auto:true}}}");asked.locator('[data-a=lockBox]').focus();p.keyboard.press('Enter');p.locator('.modal [data-a=toggleLocal]').click();asked.filter(has_text='비공개로 심사하는 원고').wait_for()
      until("document.activeElement===$('.askCard')&&!$('.slackNote')?.textContent.includes('잠김')");p.evaluate("app.slack={}");assert p.locator('#cardText').count()==0;shot('askterms')
      # Before it is asked, a passage can be taken along to the conversations.
      asked.locator('[data-ai=consent]').click();p.locator('#cardText').wait_for();assert asked.locator('.aiStart button').all_inner_texts()==['쉽게 설명','근거 찾기','번역'];shot('cardempty')
      assert asked.locator('[data-ai=keepTalk]').inner_text()=='채팅으로 열기';asked.locator('[data-ai=keepTalk]').click();ask.wait_for();pinned=p.locator('.paperAsk .aiPin');assert asked.count()==0 and p.locator('.aiStart button').all_inner_texts()==['쉽게 설명','근거 찾기'] and pinned.locator('[data-ai=pinPage]').inner_text()=='2쪽' and '연구 방법' in pinned.inner_text() and ask.get_attribute('placeholder')=='이 구절에 대해 질문하기';shot('askempty')
      # The Enter that ends Hangul composition does not send, and Escape leaves the box and not the paper.
      # The box grows with what is typed, and shrinks again.
      tall=ask.bounding_box()['height'];ask.fill('한 줄\n두 줄\n세 줄');assert ask.bounding_box()['height']>tall+30 and p.evaluate('unsent()');ask.fill('');assert not p.evaluate('unsent()');assert ask.bounding_box()['height']==tall
      # Who chooses how it is asked goes on writing. The page below the paper does not scroll.
      pill=p.locator('.paperAsk .aiPill');pill.click();p.locator('.howMenu .stops span',has_text='medium').click();p.keyboard.press('Escape');assert p.evaluate("document.activeElement===$('#askText')") and pill.inner_text()=='Claude Sonnet · medium'
      # The body is locked, as by a dialog: with the root locked too, the top bar would leave its place while a dialog is open.
      scrolls="getComputedStyle(document.body).overflowY!=='hidden'";assert not p.evaluate(scrolls) and p.evaluate("getComputedStyle(document.documentElement).overflowY")=='visible';p.locator('.besideTabs [data-beside=day]').click();assert p.evaluate(scrolls);p.locator('.besideTabs [data-beside=ask]').click()
      # The default outline window leaves the question and its draft in the reader.
      ask.fill('질문 초안')
      with p.expect_popup() as popup:reader.locator('.openOutline').click()
      popup.value.locator('md-text .cm-content').wait_for()
      assert ask.is_visible() and ask.input_value()=='질문 초안' and p.evaluate("reader.tab==='ask'")
      popup.value.close()
      ask.fill('무엇을 고정했나?');ask.evaluate("e=>e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',keyCode:229,bubbles:true}))");assert p.locator('.paperAsk .msg').count()==0
      ask.press('Escape');assert reader.count()==1 and p.evaluate("document.activeElement===$('.pdfScroll')");ask.press('Enter')
      answers.first.wait_for();until("!$('.paperAsk [data-ai=stop]')");assert p.locator('.aiAbout').count()==0 and '연구 방법' in p.locator('.msg.you .aiPassage').inner_text() and '연구 방법' in pinned.inner_text() and ask.get_attribute('placeholder')=='이 구절에 대해 이어서 질문하기'
      text=answers.first.inner_text();assert all(w in text for w in ('도구: read_pages, search_paper, read_chats','연구 방법: 무작위','p. 3: 3 쪽의 실험 결과')),text
      assert '“연구 방법: 무작위 시드를 고정하고 다섯 번 반복한다.”' in told()[0] and 'p. 2 of the paper' in told()[0] and '"paper.pdf" with 8 pages' in told()[0],told()
      assert not dialogs and answers.locator('img, [href^=javascript]').count()==0
      # The pages it names turn to them, and those that the paper has not do nothing.
      assert answers.locator('[data-turn]').all_inner_texts()==['p. 2','p. 3','p. 8'] and answers.locator('code').inner_text()=='(p. 1)';answers.get_by_text('p. 8',exact=True).click();until("$('.pdfPage').value==='8'");shot('askanswer')
      # A part of an answer about a passage becomes a note beside it, with the marks of a power that are not seen, and what is asked next brings it, also in another conversation.
      assert answers.locator('.md sup').evaluate('e=>[...e.childNodes].map(n=>n.getClientRects?.()[0]?.width)')==[0,None,0]
      p.evaluate("()=>{const b=$('.msg.reply .md b');getSelection().selectAllChildren(b)}");assert answers.locator('[data-ai=remember]').count()==0;answers.locator('[data-ai=leave]').click()
      kept=['답변',f'> 연구 방법: 무작위 시드를 고정하고 다섯 번 반복한다.\n> [paper.pdf 2쪽](#pdf-{sha}-2)\n\n연구 방법: 무작위 시드를 고정하고 다섯 번 반복한다. 10^{{3}}'];assert written(today)==[kept],written(today)
      p.evaluate('getSelection().removeAllRanges()');answers.locator('[data-ai=keep]').click();assert '도구: read_pages' in p.input_value('#addText');p.keyboard.press('Escape')
      send('다음 질문');until("$$('.paperAsk .msg.reply').length===2&&!$('.paperAsk [data-ai=stop]')");assert '[답변] p. 2, on “연구 방법' in told()[1] and '비공개' not in told()[1] and 'You answer questions' not in told()[1],told()[1]
      send('또 질문');until("$$('.paperAsk .msg.reply').length===3&&!$('.paperAsk [data-ai=stop]')");assert '[답변]' not in told()[2]
      # What is asked on is about the pinned passage, which is named once in the log.
      assert 'about this passage on p. 2' in told()[2] and p.locator('.paperAsk .msg.you .aiPassage').count()==1 and p.locator('.page[data-page-number="2"] .noteSign[data-talk]').count()<2
      # In Korean it is translated once, with its page around it, and nothing is translated while the original is chosen.
      had=len(told());assert p.evaluate("prefs.pinShow||''")=='';pinned.locator('[data-v=ko]').click();pinned.locator('.pinKorean',has_text='옮긴 구절: 연구 방법').wait_for();assert len(told())==had+1 and '--- the page of the passage' in told()[-1] and pinned.locator('.pinOrig').count()==0;shot('pinko')
      pinned.locator('[data-v=both]').click();assert pinned.locator('.pinOrig').count()==1 and pinned.locator('.pinKorean').count()==1 and len(told())==had+1;shot('pinboth')
      assert json.loads(next((tmp/'data/assistant/papers'/sha).glob('passages-ko.json')).read_text())
      pinned.locator('[data-ai=pinShow][data-v=""]').click();assert pinned.locator('.pinKorean').count()==0
      pinned.locator('[data-ai=pinFold]').click();assert pinned.bounding_box()['height']<80;pinned.locator('[data-ai=pinFold]').click()
      pinned.locator('[data-ai=pinPage]').click();p.locator('.pdfMarks i.hot').first.wait_for()
      # Its lower edge is dragged, and twice clicked goes back.
      p.evaluate("$('.pinText').textContent='긴 구절 '.repeat(400)");tall=pinned.bounding_box()['height'];e=pinned.locator('.pinGrip').bounding_box();p.mouse.move(e['x']+40,e['y']+5);p.mouse.down();p.mouse.move(e['x']+40,e['y']+65);p.evaluate('savePrefs({})');p.mouse.up() # an earlier change is answered meanwhile
      assert pinned.bounding_box()['height']>tall+40;until("h=>prefs.sizes?.pinned>h",tall);pinned.locator('.pinGrip').dblclick();assert abs(pinned.bounding_box()['height']-tall)<2
      # Without it the next question is about the whole paper, until the line in the log pins it again.
      pinned.locator('[data-ai=unpin]').click();assert pinned.count()==0 and ask.get_attribute('placeholder')=='이 논문에 대해 질문하기'
      p.locator('.paperAsk .aiQuote').click();pinned.wait_for();field.fill('8');field.press('Enter')
      # What is selected in an answer stays selected while the conversation goes on.
      assert p.evaluate("()=>{const {messages}=talksOf(reader.paper.sha).open,s=getSelection();s.selectAllChildren($('.msg.reply .md b'));const was=s.toString();messages.push({role:'you',text:'x'});drawAsk();const now=s.toString();messages.pop();drawAsk();s.removeAllRanges();return was&&was===now&&$$('.paperAsk .msg').length===messages.length}")
      p.locator('.besideTabs [data-beside=notes]').click();assert rows.count()==1 and '자리를 찾지' not in rows.inner_text() and p.locator('.noteList .hint').count()==0;rows.click();note.wait_for();assert p.input_value('.pdfPage')=='2';p.keyboard.press('Escape')
      # That of a question about the whole paper has no passage and no page to turn to.
      p.evaluate("rememberAnswer('논문 전체에 대한 답')");row=rows.filter(has_text='전체에 대한 답');row.click();note.wait_for();assert note.locator('.notePassage').count()==0 and p.input_value('.pdfPage')=='2'
      note.locator('.drop').click();p.locator('.modal .btn.warn').click();row.wait_for(state='detached')
      # Several at once: one waits, another is answered, two more wait and are stopped, and a fourth is not taken. What was typed stays with its own.
      p.locator('.besideTabs [data-beside=ask]').click();p.locator('.paperAsk [data-ai=new]').click();send('기다려 하나');p.locator('#askAnswer',has_text='기다리는 중').wait_for();ask.fill('쓰던 말')
      p.locator('.paperAsk [data-ai=new]').click();assert ask.input_value()=='' and p.locator('.paperAsk .msg').count()==0 and pinned.count()==0;send('기억하나?');until("$$('.paperAsk .msg.reply').length===1&&!$('.paperAsk [data-ai=stop]')")
      assert '[답변] p. 2, on “연구 방법' in told()[5] and '기다려' not in told()[5]
      for n in ('둘','셋'):p.locator('.paperAsk [data-ai=new]').click();send('기다려 '+n);p.locator('#askAnswer',has_text='기다리는 중').wait_for()
      p.locator('.paperAsk [data-ai=new]').click();send('넷');p.locator('.toast.err',has_text='한 번에 세 개까지').click();assert ask.input_value()=='넷' and p.locator('.paperAsk .msg').count()==0 and len(told())==8;ask.fill('')
      chats();assert talks.count()==5 and p.locator('.talkList .waiting').count()==3;shot('asklist');chats()
      for n in ('둘','셋'):chats();talks.filter(has_text='기다려 '+n).locator('[data-ai=goto]').click();p.locator('.paperAsk [data-ai=stop]').click();p.locator('.paperAsk .aiNote',has_text='중지했습니다').wait_for()
      chats();assert p.locator('.talkList .waiting').count()==1
      talks.filter(has_text='기다려 하나').locator('[data-ai=goto]').click();assert ask.input_value()=='쓰던 말' and p.locator('#askAnswer').inner_text().startswith('기다리는 중')
      # It goes on while its paper is closed. The words of a scan are missing, which is said before anything is sent.
      reader.locator('.pdfClose').click();line('scan.pdf').click();p.locator('.paperAsk .aiStart button').first.click();p.locator('.paperAsk',has_text='글자가 없는 PDF입니다').wait_for();assert len(told())==8;(bin/'go').touch()
      p.wait_for_timeout(300);reader.locator('.pdfClose').click();line('paper.pdf').click();until("$('.paperAsk .msg.reply')?.innerText.includes('기다리는 중 끝')");assert ask.input_value()=='쓰던 말'
      # Below 900 px it is in the sheet, and it is all there after a restart.
      p.set_viewport_size(dict(width=750,height=860));p.locator('#pdfReader.cover').wait_for();reader.locator('.noteToggle').click();ask.wait_for();assert p.locator('.besideTabs button:visible').all_inner_texts()==['주석','질문','번역'];shot('ask750')
      # Escape closes the open choice, and not the sheet as well.
      pill.click();p.locator('.howMenu').wait_for();p.keyboard.press('Escape');assert p.locator('#overlay .howMenu').count()==0 and p.locator('#pdfReader.cover.listed').count()==1
      # However low the sheet and long the question, the button to send it stays in sight.
      p.evaluate("$('#pdfReader').style.setProperty('--sheet','150px')");ask.fill('줄\n'*12);low=p.locator('.paperAsk [data-ai=send]').bounding_box();assert low['y']+low['height']<=860 and ask.bounding_box()['height']>=20,low
      ask.fill('  ');assert p.locator('.paperAsk [data-ai=send]').is_disabled();ask.fill('쓰던 말');assert p.locator('.paperAsk [data-ai=send]').is_enabled()
      # A pinned passage gives way to the answer below it, and that to the button.
      for tall,least in ((285,60),(230,30)):
        p.evaluate("h=>{Object.assign(talksOf(reader.paper.sha).open,{pin:{passage:'긴 구절 '.repeat(90),page:2,nth:1},unpinned:false});drawAsk();$('#pdfReader').style.setProperty('--sheet',h+'px')}",tall)
        low=p.locator('.paperAsk [data-ai=send]').bounding_box();log=p.locator('#askLog').bounding_box();assert low['y']+low['height']<=860 and log['height']>=least and p.locator('.aiPin').bounding_box()['height']>=40,(tall,low,log)
      p.evaluate("talksOf(reader.paper.sha).open.pin=null;drawAsk();$('#pdfReader').style.removeProperty('--sheet')")
      p.set_viewport_size(dict(width=1280,height=860));p.reload();p.locator('#work .cm-content').wait_for();line('paper.pdf').click();ask.wait_for();
      # Only the passage of a card is where the card stands. Notes are not, before the first one is opened.
      until('reader?.viewer?.pagesCount&&$(".page .textLayer span")');p.evaluate("()=>{const paper=paperHere(),page=reader.viewer.currentPageNumber,text=$(`.page[data-page-number=\"${page}\"] .textLayer span`).textContent;window.added=addNote(paper,'핵심',pdfPassage(paper,{text,page}));notesChanged()}")
      p.locator('.pdfMarks [data-note]').first.wait_for();assert p.locator('.pdfMarks [data-card]').count()==0;p.evaluate('dropNote(added)');until('saved===version')
      assert '기다려 하나' in p.locator('[data-ai=talks]').inner_text() and answers.count()==1
      # All that was asked, by conversation or by page. A question leads to its place in the paper and in the conversation.
      chats();rows2=p.locator('.talkList .asked');assert talks.count()==5 and rows2.all_inner_texts()==['다음 질문\n2쪽','또 질문\n2쪽'],rows2.all_inner_texts()
      # Drawing the list again, as when the paper is ready, leaves the box to search as it is.
      p.fill('#talkTerm','또 ');p.evaluate("window.box=$('#talkTerm');drawAsk()");p.keyboard.type('질');assert p.evaluate("$('#talkTerm')===box") and p.input_value('#talkTerm')=='또 질'
      assert talks.count()==1 and rows2.count()==1 and talks.locator('[data-ai=goto]').get_attribute('data-v').endswith('/0');p.fill('#talkTerm','없는 말');p.locator('.talkList',has_text='찾는 내용이 없습니다').wait_for();p.fill('#talkTerm','')
      p.locator('[data-ai=by][data-v=page]').click();assert p.locator('.talkList h3').all_inner_texts()==['논문 전체','2쪽'],p.locator('.talkList h3').all_inner_texts();shot('askpages')
      field.fill('7');field.press('Enter');rows2.filter(has_text='무엇을 고정했나?').last.click();number(2);ask.wait_for();assert '무엇을 고정했나?' in p.locator('[data-ai=talks]').inner_text() and p.evaluate("[$('#askLog').scrollTop<12,$('#askLog').scrollHeight>$('#askLog').clientHeight+50]")==[True,True]
      chats();p.locator('[data-ai=by][data-v=talk]').click();p.evaluate('drawNotes(true)');talks.filter(has_text='무엇을 고정했나?').locator('[data-a=talkdrop]').click();p.locator('.modal [data-a=talkdropped]').click();p.locator('.modal').wait_for(state='detached')
      p.wait_for_timeout(200);assert talks.count()==4 and sum('"gone"' not in f.read_text('utf-8') for f in (tmp/'data/assistant/papers'/sha).glob('chat-*.json'))==4;chats()
      # What is chosen in one conversation stays when another one is answered, and a starter leaves what was being typed.
      (bin/'go').unlink();p.locator('.paperAsk [data-ai=new]').click();send('기다려 넷');p.locator('#askAnswer',has_text='기다리는 중').wait_for()
      p.locator('.paperAsk [data-ai=new]').click();ask.fill('쓰던 질문')
      # A question that was only begun stays with its own when another conversation is begun beside it.
      chats();assert talks.filter(has_text='새 대화').count()==1;p.locator('.paperAsk [data-ai=new]').click();assert ask.input_value()=='';ask.fill('쓰던 질문');p.locator('.paperAsk .aiStart button').first.click();until("$$('.paperAsk .msg.reply').length===1&&!$('.paperAsk [data-ai=stop]')");assert ask.input_value()=='쓰던 질문'
      assert '8/8쪽' in answers.first.inner_text() and answers.first.locator('[data-evidence]').count()==1
      p.evaluate("getSelection().selectAllChildren($('.msg.reply .md b'))");(bin/'go').touch();until("talksOf(reader.paper.sha).chats.every(c=>!c.live)");assert '연구 방법' in p.evaluate('getSelection().toString()')

      # With the conversations shown, 질문 pins the passage in the open one. A card comes where they are not shown.
      p.evaluate("getSelection().removeAllRanges()");had=len(told());field.fill('4');field.press('Enter');p.locator('.page[data-page-number="4"] .textLayer span').first.wait_for();
      p.evaluate(pick,[4,0,'연구']);bar.locator('.ask').click();pinned.filter(has_text='연구').wait_for();assert asked.count()==0 and p.evaluate("document.activeElement===$('#askText')") and '새 대화로' in pinned.inner_text() and len(told())==had
      pinned.locator('[data-ai=unpin]').click();p.locator('.besideTabs [data-beside=notes]').click()
      # A question by a passage: a card on the paper. It goes on while it is closed, and its sign brings it back.
      (bin/'go').unlink();signs=p.locator('.page[data-page-number="2"] .noteSign[data-talk]');field.fill('2');field.press('Enter');p.locator('.page[data-page-number="2"] .textLayer span').first.wait_for();had=len(told())
      p.evaluate(pick,[2,0,'Results']);bar.locator('.ask').click();p.locator('#cardText').wait_for();assert p.locator('.pdfMarks [data-card]').count()==1 and not cards();p.keyboard.type('기다려 카드');p.keyboard.press('Enter')
      asked.filter(has_text='기다리는 중').wait_for();p.keyboard.press('Escape');asked.wait_for(state='detached');assert reader.count()==1 and signs.count()==1 and signs.get_attribute('title')=='팝업으로 열기 · 기다려 카드'
      (bin/'go').touch();until("talksOf(reader.paper.sha).chats.every(c=>!c.live)");signs.click();asked.filter(has_text='기다리는 중 끝').wait_for();assert len(told())==had+1 and len(cards())==1;p.wait_for_timeout(300);shot('card')
      assert signs.get_attribute('aria-label')=='임시 질문 · 기다려 카드'
      box=asked.bounding_box();mark=p.locator('.pdfMarks [data-card]').first.bounding_box();assert box['y']>=mark['y']+mark['height'] or box['y']+box['height']<=mark['y'],(box,mark)
      send_=p.locator('.askCard [data-ai=send]').bounding_box();assert send_['y']+send_['height']<=box['y']+box['height'],(send_,box)
      # Dragged by its head it keeps its place by the passage, and by its edges and corners it takes a size for the next card.
      def drag(x,y,dx,dy):p.mouse.move(x,y);p.mouse.down();p.mouse.move(x+dx,y+dy,steps=4);p.mouse.up();p.wait_for_timeout(150)
      at=asked.locator('.aiHead > span').first.bounding_box();drag(at['x']+10,at['y']+6,50,30);moved=asked.bounding_box();assert moved['x']>box['x']+30 and moved['y']>box['y']+15,(box,moved)
      p.evaluate('reader.box.scrollTop+=20');p.wait_for_timeout(150);assert abs(asked.bounding_box()['y']-moved['y'])<3,(moved,asked.bounding_box());p.evaluate('reader.box.scrollTop-=20');p.wait_for_timeout(150)
      asked.locator('.aiHead > span').first.dblclick();p.wait_for_timeout(200);home=asked.bounding_box();assert abs(home['x']-box['x'])<3 and abs(home['y']-box['y'])<3,(box,home);at=asked.locator('.aiHead > span').first.bounding_box();drag(at['x']+10,at['y']+6,50,30)
      edge=lambda:(p.wait_for_timeout(60),p.evaluate("getComputedStyle($('.askCard')).cursor"))[1];b=asked.bounding_box()
      p.mouse.move(b['x']+b['width']-2,b['y']+b['height']/2);assert edge()=='ew-resize';p.mouse.move(b['x']+4,b['y']+4);assert edge()=='nwse-resize'
      drag(b['x']+b['width']-2,b['y']+b['height']/2,60,0);assert abs(asked.bounding_box()['width']-b['width']-60)<3,(b,asked.bounding_box())
      b=asked.bounding_box();drag(b['x']+b['width']/2,b['y']+b['height']-2,0,-60);low=asked.bounding_box();assert abs(low['height']-b['height']+60)<3 and abs(low['y']-b['y'])<3,(b,low)
      drag(low['x']+4,low['y']+4,-30,-20);grown=asked.bounding_box();assert abs(grown['width']-low['width']-30)<3 and abs(grown['height']-low['height']-20)<3,(low,grown)
      drag(grown['x']+4,grown['y']+grown['height']-4,-3000,3000);far=asked.bounding_box();shown=p.locator('.pdfScroll').bounding_box();assert far['x']>=shown['x'] and far['y']+far['height']<=shown['y']+shown['height'],(far,shown)
      send_=p.locator('.askCard [data-ai=send]').bounding_box();assert send_['y']+send_['height']<=far['y']+far['height'];shot('cardsized')
      # Its words can still be selected.
      words=asked.locator('.msg.reply').first.bounding_box();drag(words['x']+2,words['y']+8,120,0);assert p.evaluate('getSelection().toString()');p.evaluate('getSelection().removeAllRanges()')
      wide=p.evaluate('prefs.sizes.card');assert abs(wide-far['width'])<2 and p.evaluate('prefs.sizes.cardTall')>100,(wide,far)
      # The next card is as wide, and as tall only as what it holds.
      p.keyboard.press('Escape');p.evaluate("setSize('cardTall',600)");p.evaluate(pick,[2,0,'연구',None,'반복한다']);bar.locator('.ask').click();p.locator('#cardText').wait_for();p.wait_for_timeout(300);b=asked.bounding_box();assert abs(b['width']-wide)<2 and b['height']<300,(b,wide)
      p.keyboard.press('Escape');p.evaluate("for(const k of ['card','cardTall'])setSize(k,0),saveSize(k)")
      signs.click();asked.filter(has_text='기다리는 중 끝').wait_for()
      # The same passage has one asked. A translation of it is asked at once, and only once,
      # unless the answer was stopped.
      p.keyboard.press('Escape')
      for _ in range(2):p.evaluate(pick,[2,0,'Results']);bar.locator('.korean').click();asked.filter(has_text='한국어로 번역해 줘').wait_for();until("!$('.askCard [data-ai=stop]')");assert asked.locator('.msg.reply').count()==2
      assert len(told())==had+2 and len(cards())==1
      p.evaluate("reader.card.messages.at(-1).note='중지했습니다'");p.keyboard.press('Escape');p.evaluate(pick,[2,0,'Results']);bar.locator('.korean').click();until("$$('.askCard .msg.reply').length===3&&!$('.askCard [data-ai=stop]')")
      # With its tool gone, the card shows the other one before that gets anything.
      p.keyboard.press('Escape');p.evaluate("talksOf(reader.paper.sha).info.tools={claude:false,codex:true}");p.evaluate(pick,[2,0,'Results']);p.evaluate("reader.card||talksOf(reader.paper.sha).chats.filter(c=>c.temp).forEach(c=>c.messages.at(-1).note='중지했습니다')")
      bar.locator('.korean').click();asked.filter(has_text='Codex').wait_for();p.wait_for_timeout(300);assert len(told())==had+3 and asked.locator('.msg.you').count()==3
      p.evaluate("()=>{talksOf(reader.paper.sha).info.tools={claude:true,codex:false};drawTalks()}")
      # A card above its passage grows upwards.
      p.evaluate("()=>{const m=$('.pdfMarks [data-card]').getBoundingClientRect(),b=reader.box.getBoundingClientRect();reader.box.scrollTop-=b.bottom-60-m.bottom;const c=$('.askCard');c.dataset.side='above';c.style.height='150px';placeCard()}");p.wait_for_timeout(100)
      p.evaluate("$('.askCard').style.height='300px'");p.wait_for_timeout(200);box=asked.bounding_box();mark=p.locator('.pdfMarks [data-card]').first.bounding_box();assert box['height']>=280 and box['y']+box['height']<=mark['y'],(box,mark)
      # It is told apart from the conversations until it is moved to them, which it stays after a restart.
      p.keyboard.press('Escape');p.locator('.besideTabs [data-beside=ask]').click();chats();p.locator('.talkList section',has_text='임시 질문 · 7일').locator('.talk').click(position=dict(x=60,y=12));asked.wait_for()
      # Nothing can be asked while it is moved.
      assert p.evaluate("async()=>{const c=reader.card,moved=keepTalk(c);sendAsk('둘로 나뉜 질문',c);await moved;return c.messages.length}")==6
      ask.wait_for();assert asked.count()==0 and answers.count()==3 and not cards();send('이어서');until("$$('.paperAsk .msg.reply').length===4&&!$('.paperAsk [data-ai=stop]')")
      chats();assert p.locator('.talkList section').count()==0 and talks.filter(has_text='기다려 카드').count()==1;chats()
      # A card in which nothing was asked leaves nothing behind.
      p.locator('.besideTabs [data-beside=notes]').click();p.evaluate(pick,[2,0,'연구',None,'반복한다']);bar.locator('.ask').click();p.locator('#cardText').wait_for();p.keyboard.press('Escape');assert signs.count()==1 and not cards();p.locator('.besideTabs [data-beside=ask]').click()
      # The list leads to the right conversation though a card was made since, and its search box stays while an answer ends.
      (bin/'go').unlink();p.locator('.paperAsk [data-ai=new]').click();send('기다려 다섯');p.locator('#askAnswer',has_text='기다리는 중').wait_for();chats();p.locator('#talkTerm').click();p.evaluate("window.box=$('#talkTerm')")
      (bin/'go').touch();until("talksOf(reader.paper.sha).chats.every(c=>!c.live)");assert p.locator('.talkList .waiting').count()==0 and p.evaluate("$('#talkTerm')===box&&document.activeElement===box")
      p.evaluate(pick,[2,0,'연구',None,'반복한다']);bar.locator('.ask').click();p.locator('#cardText').fill('쓰던 카드');talks.filter(has_text='기다려 카드').locator('[data-ai=goto]').click();ask.wait_for();assert '기다려 카드' in p.locator('[data-ai=talks]').inner_text()
      # Moved before it is asked, it takes the place of nothing that is being written.
      ask.fill('다른 말');asked.locator('[data-ai=keepTalk]').click();until("$('#askText').value==='쓰던 카드'");assert '이전 대화' in p.locator('[data-ai=talks]').inner_text() and pinned.count()==1
      chats();talks.filter(has_text='기다려 카드').locator('[data-ai=goto]').click();assert ask.input_value()=='다른 말'
      # Of the same word asked about in two places, the list leads to the one that was asked about.
      assert p.evaluate("()=>{const P=talksOf(reader.paper.sha),c=newTalk();c.messages=[1,3].map(nth=>({role:'you',text:'어디',page:2,passage:'re',nth}));P.chats.push(c);const y=[0,1].map(at=>{reader.target=c.messages[at];pdfGo(2);return $$('.pdfMarks .hot').length+' '+$('.pdfMarks .hot').getBoundingClientRect().left});P.chats.pop();return y[0][0]+y[1][0]+(y[0]!==y[1])}")=='11true'

      # A card goes on in the tab also while it is answered, and is kept then.
      p.locator('.besideTabs [data-beside=notes]').click();(bin/'go').unlink();field.fill('5');field.press('Enter');p.locator('.page[data-page-number="5"] .textLayer span').first.wait_for();p.evaluate(pick,[5,0,'연구']);bar.locator('.ask').click();p.locator('#cardText').fill('기다려 옮김');p.locator('#cardText').press('Enter');asked.filter(has_text='기다리는 중').wait_for()
      asked.locator('[data-ai=keepTalk]').click();p.locator('#askAnswer',has_text='기다리는 중').wait_for();assert asked.count()==0 and '연구' in pinned.inner_text() and p.evaluate("document.activeElement===$('#askText')");until('!paperTalks.get(reader.paper.sha).open.moving');assert not cards()
      ask.fill('이어서 쓰던 말');(bin/'go').touch();until("talksOf(reader.paper.sha).chats.every(c=>!c.live&&!c.moving)");assert not cards() and ask.input_value()=='이어서 쓰던 말' and '기다리는 중 끝' in answers.last.inner_text()
      assert p.locator('.page[data-page-number="5"] .noteSign[data-talk]').get_attribute('title').startswith('채팅으로 열기')
      # The sign and the passage itself bring back what was asked about it: the question in the log, and over it the passage with its Korean.
      five='.page[data-page-number="5"] ';moved=p.locator(five+'.noteSign[title$="기다려 옮김"]');done=lambda n:until(f"$$('.paperAsk .msg.reply').length==={n}&&!$('.paperAsk [data-ai=stop]')")
      # Its Korean stands over the conversation and not in it, and is made when it is asked for, not with a question.
      ask.fill('');had=answers.count();was=len(told());p.evaluate(pick,[5,0,'연구']);bar.locator('.korean').click();pinned.locator('.pinKorean',has_text='옮긴 구절: 연구').wait_for();assert len(told())==was+1 and answers.count()==had and asked.count()==0 and p.evaluate("document.activeElement===$('#askText')");shot('pinned')
      p.evaluate(pick,[5,0,'page']);bar.locator('.ask').click();pinned.filter(has_text='page 5').wait_for();send('둘째 질문');done(had+1);assert len(told())==was+2 and pinned.locator('.pinKorean').count()==0 and pinned.locator('.current').inner_text()=='원문' and p.evaluate('prefs.pinShow')=='ko'
      assert p.locator(five+'.noteSign[data-talk]').count()==2
      pinned.locator('[data-v=ko]').click();pinned.locator('.pinKorean',has_text='옮긴 구절: page 5').wait_for();moved.click()
      assert p.evaluate("$('#askLog').getAnimations({subtree:true}).map(a=>a.effect.target.innerText).join()").endswith('기다려 옮김');pinned.locator('.pinKorean',has_text='옮긴 구절: 연구').wait_for()
      def passage(i):
        at=p.locator(five+f'.pdfMarks i.bare[data-talk]').nth(i).bounding_box();return at['x']+at['width']/2,at['y']+at['height']/2
      assert p.locator(five+'.pdfMarks i:not(.bare)').count()==1;tops=p.evaluate("s=>$$(s).map(m=>m.getBoundingClientRect().top)",five+'.pdfMarks i.bare[data-talk]');other=tops.index(min(tops))
      p.mouse.move(*passage(other));assert p.locator(five+'.noteSign.near').get_attribute('title').endswith('둘째 질문');shot('passagenear')
      # A second click selects a word there and opens nothing.
      p.mouse.dblclick(*passage(other));p.wait_for_timeout(400);assert 'page' in p.evaluate('getSelection().toString()') and '구절: 연구' in pinned.inner_text()
      p.mouse.click(*passage(other));p.wait_for_timeout(400);assert '구절: 연구' in pinned.inner_text() # it only let go of the word
      p.mouse.click(*passage(other));pinned.filter(has_text='page 5').wait_for()
      # Who wants to go on elsewhere takes the passage into a new conversation. Its questions have one sign.
      ask.fill('셋째 질문');pinned.locator('[data-ai=pinNew]').click();assert p.locator('.paperAsk .msg').count()==0 and 'page 5' in pinned.inner_text() and pinned.locator('[data-ai=pinNew]').count()==0 and ask.input_value()=='셋째 질문'
      # Coming to it from the list leaves it its passage, and one deleted meanwhile is not opened.
      assert p.evaluate("()=>{const P=talksOf(reader.paper.sha);showTalk(P,P.open,0);openAsked(['gone/0']);return P.open.about?.page}")==5;ask.press('Enter');done(1)
      both=p.locator(five+'.noteSign[title="이 구절의 질문 2개 보기"]');assert both.inner_text()=='2' and p.locator(five+'.noteSign[data-talk]').count()==2;both.click();choices=p.locator('.modal.menu .asked');assert choices.count()==2;p.wait_for_timeout(300);shot('passagemenu')
      choices.filter(has_text='둘째 질문').click();done(had+1);assert '둘째 질문' in p.locator('.paperAsk .aiLog').inner_text();pinned.locator('[data-ai=pinShow][data-v=""]').click()
      # The answer of a card can stay beside the text. Its question then has no sign of its own, until that note is gone.
      # A question that is no longer wanted goes at once.
      field.fill('7');field.press('Enter');p.locator('.page[data-page-number="7"] .textLayer span').first.wait_for();p.locator('.besideTabs [data-beside=notes]').click();p.evaluate(pick,[7,0,'page']);bar.locator('.korean').click();asked.locator('.msg.reply').wait_for();until("!$('.askCard [data-ai=stop]')")
      seven='.page[data-page-number="7"] ';assert asked.locator('[data-ai=remember]').count()==0;asked.locator('[data-ai=leave]').click();asked.wait_for(state='detached');left=p.locator(seven+'.besideNote');left.filter(has_text='도구').wait_for();shot('left')
      mark=p.locator(seven+'.pdfMarks i[data-note$="-answer"]').first.bounding_box();at=left.bounding_box();assert at['x']>=mark['x']+mark['width'] and abs(at['y']-mark['y'])<12 and p.locator(seven+'.noteSign').count()==0 and len(cards())==1,(mark,at)
      until('saved===version');assert '-answer' in p.evaluate("draft.parts.at(-1).id") and p.evaluate("draft.parts.at(-1).title")=='답변'
      # A comment of other words there is not that answer, and the question has its sign again.
      left.click();note.locator('.cm-content').click();p.keyboard.press('ControlOrMeta+a');p.keyboard.type('다른 답');p.keyboard.press('Escape');p.locator(seven+'.noteSign[data-talk]').wait_for();assert left.inner_text()=='다른 답'
      left.click();p.locator('.noteCard .drop').click();p.locator('.modal .btn.warn').click();p.locator(seven+'.noteSign[data-talk]').click();asked.wait_for();asked.locator('[data-ai=dropCard]').click();asked.wait_for(state='detached');until("!$('.page[data-page-number=\"7\"] .noteSign')");assert not cards() and left.count()==0
      # The translation that a card asked for is that of the pinned passage.
      field.fill('6');field.press('Enter');p.locator('.page[data-page-number="6"] .textLayer span').first.wait_for();p.evaluate(pick,[6,0,'page']);bar.locator('.korean').click();asked.locator('.msg.reply').wait_for();until("!$('.askCard [data-ai=stop]')");asked.locator('[data-ai=keepTalk]').click();pinned.filter(has_text='page 6').wait_for();had=len(told())
      pinned.locator('[data-v=ko]').click();pinned.locator('.pinKorean',has_text='도구').wait_for();p.wait_for_timeout(300);assert len(told())==had
      pinned.locator('[data-ai=pinShow][data-v=""]').click()
      # While a card translates a passage it is not translated once more, and what came is found from everywhere.
      assert p.evaluate("()=>{const P=talksOf(reader.paper.sha),show=prefs.pinShow,at={page:6,passage:'page 6 or so'},c={...newTalk(),temp:true,messages:[{role:'you',text:toKorean,...at}],live:newAnswer()},seen=()=>[Object.keys(P.turning).length,$('.pinState')?.innerText||$('.pinKorean')?.innerText];P.chats.push(c);Object.assign(P.open,{about:at,unpinned:false});showPin(P,at,'ko');const got=[seen()];c.live=null;c.messages.push({role:'ai',text:'여섯 쪽'});drawAsk();got.push(seen());P.chats.pop();P.unkept[passageKey(at)]=true;drawAsk();got.push([$('.aiPin .current').innerText,$$('[data-ai=pinRetry]').length]);delete P.unkept[passageKey(at)];P.open.about=null;prefs.pinShow=show;drawAsk();return got}")==[[0,'번역 중…'],[0,'여섯 쪽'],['원문',1]]
      # Where it was stopped there is none, and nothing is translated unasked.
      assert p.evaluate("()=>{const P=talksOf(reader.paper.sha),was=P.open,show=prefs.pinShow;P.open={...newTalk(),messages:[{role:'you',text:toKorean,page:6,passage:'page 6 or so'},{role:'ai',text:'쪽',note:'중지했습니다'}]};prefs.pinShow='ko';drawAsk();const got=[Object.keys(P.turning).length,$$('.paperAsk [data-ai=pinRetry]').length];P.open=was;prefs.pinShow=show;drawAsk();return got}")==[0,0]

      # A page in Korean: on demand, once, and there again after a restart. It follows the page.
      field.fill('2');field.press('Enter');p.locator('.page[data-page-number="2"] .textLayer span').first.wait_for()
      turned=p.locator('.paperTranslation');p.locator('.besideTabs [data-beside=translation]').click();turned.filter(has_text='2쪽 번역하기').wait_for();shot('translate');had=len(told());turned.locator('[data-ai=translate]').click()
      turned.locator('.md b',has_text='옮김').wait_for();until("!$('[data-ai=translateStop]')");assert '연구 방법' in turned.inner_text() and len(told())==had+1 and '3 쪽의 실험 결과' in told()[-1].split('--- after the page')[1] and 'You answer questions' not in told()[-1];shot('translated')
      assert 'LaTeX inside $...$' in told()[-1]
      turned.locator('[data-ai=original]').click();original=p.locator('#overlay .originalPage canvas');original.wait_for()
      width=original.bounding_box()['width'];original.click();assert original.bounding_box()['width']>width
      p.keyboard.press('Escape');assert field.input_value()=='2' and turned.is_visible() and len(told())==had+1
      # Another window can change who translates, one thing at a time, and the button names it. It fits in half a window.
      p.set_viewport_size(dict(width=750,height=860));p.locator('#pdfReader.cover').wait_for()
      if not turned.is_visible():reader.locator('.noteToggle').click()
      p.evaluate("()=>{for(let n=1;n<=reader.doc.numPages;n++)talksOf(reader.paper.sha).info.translated[n]??='x';drawTranslation()}")
      p.evaluate("async()=>{await savePrefs({ai:{translate:{effort:'medium'}}});await savePrefs({ai:{translate:{models:{claude:'haiku'}}}});await savePrefs({ai:{translate:{models:{codex:'sol'}}}})}")
      assert turned.locator('.aiPill').inner_text()=='Claude Haiku · medium' and p.evaluate("prefs.ai.translate.models.codex")=='sol'
      room=p.evaluate("()=>{const r=e=>e.getBoundingClientRect(),h=$('.paperTranslation .aiHead');return [r([...h.querySelectorAll('button')].at(-1)).right,r($('#pdfReader .noteShut')).left,r(h.querySelector('b')).right,r(h.querySelector('.aiPill')).left]}");assert room[0]<=room[1] and room[2]<=room[3],room;shot('translated750')
      p.evaluate("savePrefs({ai:{translate:{effort:'low',models:{claude:'sonnet',codex:'luna'}}}})");p.evaluate("()=>{const t=talksOf(reader.paper.sha).info.translated;for(const n in t)if(t[n]==='x')delete t[n]}")
      p.set_viewport_size(dict(width=1280,height=860));field.fill('2');field.press('Enter');turned.filter(has_text='옮김').wait_for()
      # The original of a term stands back, an index stands low, and a footnote is no italics. Citations and code stay.
      assert turned.locator('.term').all_inner_texts()==['[alignment]','[note]'] and turned.locator('sub').text_content()=='_{ℤ,x^{2}}' and turned.locator('sub sup').count()==1 and turned.locator('.aside').inner_text()=='¹ 각주[note]의 p값' and turned.locator('.md :not(.aside) > i').count()==0 and '[12]와 등[18]을' in turned.inner_text() and turned.locator('code').inner_text()=='a[b]'
      turned.locator('[data-turn]',has_text='다음 쪽').click();turned.filter(has_text='3쪽 번역하기').wait_for();field.fill('2');field.press('Enter');turned.filter(has_text='옮김').wait_for()
      until('prefs.pdfPages[reader.paper.sha]===2');p.wait_for_timeout(200);p.reload();p.locator('#work .cm-content').wait_for();line('paper.pdf').click();turned.filter(has_text='옮김').wait_for();assert len(told())==had+1
      turned.locator('[data-ai=translate]').click();until("!$('[data-ai=translateStop]')");assert len(told())==had+2
      # It is made with what was chosen when it was asked for. What cannot be stored, or was stopped, is still shown.
      kept=tmp/'data/assistant/papers'/sha/'translation-ko.json';kept.unlink();kept.mkdir();field.fill('3');field.press('Enter');turned.filter(has_text='3쪽 번역하기').wait_for()
      p.evaluate("()=>{const words=paperText;talksOf(reader.paper.sha).info.text=false;window.paperText=async()=>{prefs.ai={...prefs.ai,translate:{effort:'max'}};window.paperText=words;return true}}")
      with p.expect_request(lambda r:'"translate":true' in (r.post_data or '')) as sent:turned.locator('[data-ai=translate]').click()
      assert '"model":"sonnet","effort":"low","daybreak":false' in sent.value.post_data,sent.value.post_data
      turned.locator('.aiNote',has_text='저장하지 못했습니다').wait_for();assert '옮김' in turned.inner_text()
      # Another try that is refused leaves it, and the tool that would get the page is named beside the button.
      p.evaluate("()=>{const words=paperText;talksOf(reader.paper.sha).info.text=false;window.paperText=async()=>{window.paperText=words;throw Error('안 됨')}}");assert 'Claude Sonnet · max' in turned.locator('.aiHead').inner_text()
      turned.locator('[data-ai=translate]').click();p.locator('.toast.err',has_text='안 됨').click();turned.locator('.aiNote',has_text='저장하지 못했습니다').wait_for();assert '옮김' in turned.inner_text()
      kept.rmdir();p.evaluate("sha=>(talksOf(sha).info.text=true)&&api('assistant',{op:'text',paper:sha,pages:['','','셋','넷','기다려','','','']})",sha);(bin/'go').unlink();field.fill('4');field.press('Enter');turned.filter(has_text='4쪽 번역하기').locator('[data-ai=translate]').click()
      turned.filter(has_text='기다리는 중').locator('[data-ai=translateStop]').click();turned.locator('.aiNote',has_text='중지했습니다').wait_for();assert '기다리는 중' in turned.inner_text() and not kept.exists()
      p.locator('.besideTabs [data-beside=day]').click();reader.locator('.pdfClose').click();until('!prefs.paperTab')

    # A long paper: the first page needs only a part of the file, and far pages are dropped.
    ranged=[];p.on('response',lambda r:r.status==206 and ranged.append(int(r.headers['content-length'])))
    t=time.time();line('big.pdf').click();p.locator('#pdfReader .page[data-page-number="1"] .textLayer span').first.wait_for();opened=time.time()-t
    read=sum(ranged);assert ranged and read<len(big)/3,(read,len(big))
    t=time.time();field.fill('250');field.press('Enter');p.locator('.page[data-page-number="250"] .textLayer span').first.wait_for();jump=time.time()-t
    for n in range(1,31):field.fill(str(n*10));field.press('Enter');p.wait_for_timeout(60)
    assert p.locator('.pdfScroll canvas').count()<=24,p.locator('.pdfScroll canvas').count()
    reader.locator('.pdfClose').click();assert workers(0)
    # Closing it while parts of the file are on their way ends the worker as well.
    p.evaluate("()=>{window.quick=fetch;window.fetch=async(u,o)=>{if(new Headers(o?.headers).has('Range'))await new Promise(r=>setTimeout(r,400));return quick(u,o)}}")
    line('big.pdf').click();until("$('.pdfCount')?.textContent==='/ 300'")
    for n in range(1,11):field.fill(str(n*25));field.press('Enter');p.wait_for_timeout(60)
    reader.locator('.pdfClose').click();assert workers(0),'the worker stayed';p.evaluate('()=>{window.fetch=quick}')

    # The text fills the window, whatever margins odd and even pages have, and stays there.
    p.evaluate("prefs.paperTab='';savePrefs({paperTab:''})")
    gaps='''()=>{const box=$('.pdfScroll'),b=box.getBoundingClientRect(),spans=[...box.querySelectorAll('.textLayer span')].filter(s=>/^\\d\\./.test(s.textContent)).map(s=>s.getBoundingClientRect()).filter(r=>r.bottom>b.top&&r.top<b.bottom);
      return spans.length?[Math.min(...spans.map(r=>r.left))-b.left,b.left+box.clientWidth-Math.max(...spans.map(r=>r.right)),getComputedStyle(box).overflowX]:null}'''
    # One page has the text 40 points further left than the next, which is 30 to 60 pixels of room on one side.
    def filled():
      until("$('.pdfScroll').classList.contains('textFit')");p.wait_for_timeout(500)
      seen=[]
      for n in (3,4):
        field.fill(str(n));field.press('Enter');number(n);p.locator(f'.page[data-page-number="{n}"] .textLayer span').first.wait_for();p.wait_for_timeout(400)
        p.evaluate("n=>$('.pdfScroll').scrollTop=$(`.page[data-page-number=\"${n}\"]`).offsetTop",n);p.wait_for_timeout(400)
        p.evaluate("n=>$('.pdfScroll').scrollTop=$(`.page[data-page-number=\"${n}\"]`).offsetTop+40",n);p.wait_for_timeout(300)
        visible=p.evaluate(gaps.replace('.textLayer span',f'.page[data-page-number="{n}"] .textLayer span'));assert visible and visible[2]=='hidden',visible;seen.append(visible[:2])
      (a,b),(c,d)=seen
      assert abs(min(a,c)-14)<4 and abs(min(b,d)-14)<4,seen
    present=lambda:p.evaluate("$('.modal.menu [aria-current]').textContent")
    line('margins.pdf').click();p.locator('#pdfReader .textLayer span').first.wait_for();width=scale()
    reader.locator('.pdfScale').click();assert present()=='창 너비에 맞추기' and p.locator('.modal.menu [data-scale]').count()==8;shot('fitmenu');p.keyboard.press('Escape')
    field.fill('5');field.press('Enter');number(5);p.wait_for_timeout(300)
    place=lambda:p.evaluate("(()=>{const b=$('.pdfScroll'),g=$('.page[data-page-number=\"5\"]');return (b.scrollTop-g.offsetTop)/g.offsetHeight})()")
    p.evaluate("$('.pdfScroll').scrollTop+=300");p.wait_for_timeout(300);was=place()
    choose_scale('본문에 맞추기');until("s=>parseInt($('.pdfScale').textContent)>s",width);p.wait_for_timeout(300);assert p.input_value('.pdfPage')=='5' and abs(place()-was)<.02,(was,place())
    filled();shot('fittext1280');until("prefs.paperFit==='text'")
    # Sideways, a wheel does nothing.
    at=p.evaluate("$('.pdfScroll').scrollLeft");p.locator('.pdfScroll').hover();p.mouse.wheel(300,0);p.wait_for_timeout(300);assert p.evaluate("$('.pdfScroll').scrollLeft")==at and at>0,at
    # Another size of window, and a search.
    p.set_viewport_size(dict(width=750,height=860));p.locator('#pdfReader.cover').wait_for();filled();shot('fittext750')
    p.keyboard.press('ControlOrMeta+f');reader.locator('.pdfFind input').fill('7.30');p.locator('.textLayer .highlight').first.wait_for();number(7);p.wait_for_timeout(600)
    got=p.evaluate(gaps.replace('^\\d\\.','^7'));assert got[0]>9 and got[1]>9,got
    reader.locator('.pdfFind input').press('Escape')
    # The selection bar and the sign of a note are in what is seen.
    field.fill('3');field.press('Enter');number(3);p.locator('.page[data-page-number="3"] .textLayer span').first.wait_for();p.wait_for_timeout(300)
    p.evaluate(pick,[3,0,'3.4 ']);bar.wait_for()
    inside=lambda s:p.evaluate("s=>{const r=$(s).getBoundingClientRect(),b=$('.pdfScroll').getBoundingClientRect();return r.left>=b.left-.5&&r.right<=b.right+.5}",s)
    assert inside('.pdfSel'),'selection bar';mark_note();p.keyboard.type('여백');p.locator('.noteSign').wait_for()
    assert inside('.noteSign') and inside('.noteCard'),'note';shot('fitnote');p.keyboard.press('Escape')
    # The sign of a second note on the line stands below the first, not on the text.
    p.evaluate(pick,[3,0,'3.4 ',3,'3.5 ']);bar.wait_for();mark_note();p.keyboard.type('둘째');until("$$('.noteSign').length===2")
    signs=p.evaluate("[...$$('.noteSign')].map(s=>s.getBoundingClientRect()).map(r=>[r.left,r.top,r.bottom,r.right])");signs.sort(key=lambda r:r[1]);text=p.evaluate("[...$$('.page[data-page-number=\"3\"] .textLayer span')].find(s=>s.textContent.startsWith('3.4 ')).getBoundingClientRect().left")
    assert signs[0][0]==signs[1][0] and signs[1][1]>=signs[0][2] and signs[1][3]<=text+6,(signs,text);shot('fitsigns')
    for _ in range(2):
      if note.count()==0:p.locator('.noteSign').first.click();note.wait_for()
      note.locator('.drop').click();p.locator('.modal .btn.warn').click();p.locator('.modal').wait_for(state='detached')
    # Boxes, each in another colour than the ones before and after it, which it keeps, with their comments beside the
    # text on the right, and lines with theirs on the left. A copy has all of it.
    # The words are not there while the page is drawn in its new size.
    passage=lambda a,b:(p.wait_for_timeout(300),until("$('.page[data-page-number=\"3\"] .textLayer')?.getClientRects().length"),p.evaluate(pick,[3,0,a,3,b]),bar.wait_for())
    def penned(a,b,words,button='box'):
      passage(a,b);bar.locator('.'+button).click()
      if button=='strike':until('saved===version');p.evaluate("editNote([...document.querySelectorAll('.pdfPen .line')].at(-1).dataset.note)")
      note.wait_for();p.keyboard.type(words);until('saved===version');p.keyboard.press('Escape');note.wait_for(state='detached')
    boxes=lambda:p.evaluate('''()=>{const page=$('.page[data-page-number="3"]'),r=(e)=>e.getBoundingClientRect(),words=(a)=>r([...page.querySelectorAll('.textLayer span')].find(s=>s.textContent.startsWith(a)));
      return {colours:[...page.querySelectorAll('.pdfPen .box')].map(e=>[r(e).top,getComputedStyle(e).stroke]).sort((a,b)=>a[0]-b[0]).map(x=>x[1]),beside:[...page.querySelectorAll('.besideNote')].map(e=>[e.textContent,r(e).left>words('3.4 ').right,r(e).right<words('3.4 ').left,r(e).top-words('3.4 ').top]),fits:reader.box.scrollWidth<=reader.box.clientWidth+1}}''')
    p.set_viewport_size(dict(width=1000,height=860));p.wait_for_timeout(500);choose_scale('창 너비에 맞추기')
    penned('3.4 ','3.5 ','첫째 문단');penned('3.8 ','3.9 ','셋째 문단');penned('3.6 ','3.6 ','둘째');penned('3.12 ','3.13 ','몰라도 됨','strike');p.wait_for_timeout(300);got=boxes();shot('boxes')
    assert len(set(got['colours']))==3 and got['fits'] and sorted(x[:3] for x in got['beside'])==[['둘째',True,False],['몰라도 됨',False,True],['셋째 문단',True,False],['첫째 문단',True,False]],got
    tops=[x[3] for w in ('첫째 문단','둘째','셋째 문단') for x in got['beside'] if x[0]==w];assert tops==sorted(tops) and abs(tops[0])<12 and tops[1]-tops[0]>12,got
    was=got['colours'];p.locator('.besideNote',has_text='둘째').click();note.wait_for();note.locator('.drop').click();p.locator('.modal .btn.warn').click();p.locator('.modal').wait_for(state='detached');assert boxes()['colours']==[was[0],was[2]],(was,boxes())
    # A mark of the highlighter becomes a box.
    passage('3.6 ','3.6 ');mark_note();p.keyboard.type('다시');note.locator('.toBox').click();until("$$('.besideNote').length===4");p.keyboard.press('Escape');assert len(set(boxes()['colours']))==3
    assert p.evaluate("(()=>{const l=paperMarks().notes.map(n=>n.label).sort();return l.join()})()")=='상자,상자,상자,취소선'
    copied=p.evaluate('''async()=>{const {bytes,lost}=await paperCopy(paperHere(),paperMarks().notes),task=pdfLoad(await pdfLib(),{data:bytes}),all=await(await(await task.promise).getPage(3)).getAnnotations();task.destroy();
      return [lost,all.filter(a=>a.subtype==='Ink').map(a=>a.contentsObj.str).sort(),all.filter(a=>a.subtype==='Stamp').length]}''');assert copied==[0,['다시','몰라도 됨','셋째 문단','첫째 문단'],4],copied
    # In a narrow window signs stand for the comments.
    p.set_viewport_size(dict(width=520,height=860));until("$$('.noteSign').length===4&&!$$('.besideNote').length");p.wait_for_timeout(300);shot('boxes520');p.set_viewport_size(dict(width=1000,height=860));until("$$('.besideNote').length===4")
    p.evaluate("()=>{for(const n of [...paperMarks().notes])dropNote(n.id)}");until("!$$('.pdfPen').length&&saved===version");choose_scale('본문에 맞추기')
    # The next opening keeps the fit, and sizing by hand ends it for this paper only.
    reader.locator('.pdfClose').click();p.set_viewport_size(dict(width=1280,height=860));line('margins.pdf').click();p.locator('#pdfReader .textLayer span').first.wait_for();filled()
    for button in ('.in','.out'):
      choose_scale('본문에 맞추기');until("$('.pdfScroll').classList.contains('textFit')");reader.locator('.pdfZoom '+button).click();until("!$('.pdfScroll').classList.contains('textFit')")
    assert p.evaluate("getComputedStyle($('.pdfScroll')).overflowX==='auto'&&prefs.paperFit==='text'")
    was=scale();p.set_viewport_size(dict(width=1100,height=860));p.wait_for_timeout(500);assert scale()==was
    choose_scale('150%');until("$('.pdfScale').textContent==='150%'");reader.locator('.pdfScale').click();assert present()=='150%';p.keyboard.press('Escape')
    choose_scale('한 쪽 전체 보기');p.wait_for_timeout(300);assert p.evaluate("$('.page[data-page-number=\"'+$('.pdfPage').value+'\"]').offsetHeight<=$('.pdfScroll').clientHeight")
    assert p.evaluate("(()=>{const b=$('.pdfScroll').getBoundingClientRect(),q=$('.page[data-page-number=\"'+$('.pdfPage').value+'\"]').getBoundingClientRect();return q.top>=b.top-1&&q.bottom<=b.bottom+1})()"),'the whole page'
    reader.locator('.pdfClose').click();p.set_viewport_size(dict(width=1280,height=860))
    # A wider text further on widens the fit for good, and a page on its side can be scrolled.
    p.evaluate("prefs.paperFit='text'");line('mixed.pdf').click();until("$('.pdfScroll').classList.contains('textFit')");was=scale();go=lambda n:(field.fill(str(n)),field.press('Enter'),number(n),p.locator(f'.page[data-page-number="{n}"] .textLayer span').first.wait_for(),p.wait_for_timeout(500))
    go(9);until("s=>parseInt($('.pdfScale').textContent)<s",was);p.wait_for_timeout(300);got=p.evaluate(gaps);assert got[0]>9 and got[1]>9,got;now=scale()
    go(10);assert not p.evaluate("$('.pdfScroll').classList.contains('textFit')") and p.evaluate("$('.pdfScroll').scrollWidth>$('.pdfScroll').clientWidth");go(2);assert scale()==now and p.evaluate("$('.pdfScroll').classList.contains('textFit')")
    # The whole page, of every size, and the one that was being read.
    whole="(()=>{const b=$('.pdfScroll').getBoundingClientRect(),n=$('.pdfPage').value,q=$(`.page[data-page-number=\"${n}\"]`).getBoundingClientRect();return [+n,q.top>=b.top-1&&q.bottom<=b.bottom+1]})()"
    choose_scale('200%');go(3);p.evaluate("(()=>{const q=$('.page[data-page-number=\"3\"]');$('.pdfScroll').scrollTop=q.offsetTop+q.offsetHeight*.65})()");p.wait_for_timeout(300);assert p.input_value('.pdfPage')=='3'
    choose_scale('한 쪽 전체 보기');p.wait_for_timeout(400);assert p.evaluate(whole)==[3,True],p.evaluate(whole)
    for n in (10,9,1):go(n);assert p.evaluate(whole)==[n,True],p.evaluate(whole)
    # Also when the page was not read before, which then has the size of the first.
    reader.locator('.pdfClose').click();line('mixed.pdf').click();p.locator('#pdfReader .textLayer span').first.wait_for();go(10);assert p.evaluate(whole)==[10,True],p.evaluate(whole)
    choose_scale('본문에 맞추기');go(1);reader.locator('.pdfClose').click();line('mixed.pdf').click();p.locator('#pdfReader .textLayer span').first.wait_for();go(10);assert not p.evaluate("$('.pdfScroll').classList.contains('textFit')")
    # A link that names a page too many leads to the last.
    reader.locator('.pdfClose').click();p.evaluate("sha=>openPdf(paperBySha(sha),{page:99})",hashlib.sha256(mixed).hexdigest()[:12]);number(10);reader.locator('.pdfClose').click()
    # A scan takes the width, and a newer version's choice is no trouble.
    p.evaluate("prefs.paperFit='text'");line('scan.pdf').click();until("reader.viewer?.currentScaleValue==='page-width'");reader.locator('.pdfClose').click()
    p.evaluate("prefs.paperFit='spreads'");line('margins.pdf').click();until("reader.viewer?.currentScaleValue==='page-width'");reader.locator('.pdfClose').click()
    p.evaluate("prefs.paperFit='page-width';savePrefs({paperFit:'page-width'})");assert workers(0)

    # Sentence by sentence in a narrow paper of two columns: each box keeps to its side where one ends and the next begins
    # within a line, the letters stay large enough to be read, and the comments have room.
    (tmp/'narrow.pdf').write_bytes(narrow);(tmp/'stiff.pdf').write_bytes(narrow.replace(b'/MediaBox [0 0 595 842] /Resources',b' '*24+b'/Resources'));(tmp/'cropped.pdf').write_bytes(cropped)
    p.set_viewport_size(dict(width=1440,height=900));p.set_input_files('#files',[str(tmp/f'{n}.pdf') for n in ('narrow','stiff','cropped')]);until('draft.files.length===12&&saved===version')
    def boxed(name):
      line(name).click();until('reader.viewer?.pagesCount');p.locator('#pdfReader .textLayer span').first.wait_for()
      p.evaluate("list=>{const paper=paperHere();list.forEach((text,i)=>addNote(paper,i<4?'상자':'취소선',pdfPassage(paper,{text,page:1},i<4?1:4)+'\\n\\n'+`${i+1}번 문장에 대한 메모`,i<4?'box'+(i+1):'line'));notesChanged()}",sentences+sentences[:1])
      until("$$('.pdfPen path').length===5");p.wait_for_timeout(600)
    letters=lambda:p.evaluate("reader.letters*reader.viewer.currentScale*96/72")
    crossed='''()=>{const all=[...$$('.pdfPen .box')],inside=(a,b)=>{for(let i=0,l=a.getTotalLength();i<l;i+=3)if(b.isPointInFill(a.getPointAtLength(i)))return 1};return all.length+all.filter(a=>all.some(b=>a!==b&&inside(a,b))).length*10}'''
    boxed('narrow.pdf');shot('narrow');assert p.evaluate(crossed)==4 and letters()>8.5 and p.evaluate("reader.box.scrollWidth<=reader.box.clientWidth+1&&$$('.besideNote').length>=4"),(p.evaluate(crossed),letters(),p.evaluate('reader.room'))
    # Beside the journal is no room for comments in the middle, so those of both columns stand beside the page.
    outside="()=>{const edge=Math.max(...[...$$('.textLayer span')].map(s=>s.getBoundingClientRect().right));return paperMarks().notes.filter(n=>n.shape==='box').map(n=>$(`.besideNote[data-note=\"${n.id}\"]`).getBoundingClientRect().left>edge)}"
    assert p.evaluate("reader.room.open")==0 and p.evaluate(outside)==[True]*4,p.evaluate(outside)
    # A short word of the next sentence at the end of a line stays out of the box that goes further above it.
    assert p.evaluate("()=>{const rects=[[0,100],[0,94]].map(([left,right],i)=>({left,right,top:i*12,bottom:i*12+10})),next={left:97,right:100,top:12,bottom:22},others=()=>[next];return strokesOf({shape:'box'},{rects,others,ends:()=>[undefined,next],covered:()=>coversOf(rects,others())})[0].filter(([,y])=>y>15).every(([x])=>x<97)}")
    # From another size it fits as when it was opened. The pointer tells the sentences of one line apart.
    was=letters();choose_scale('125%');choose_scale('창 너비에 맞추기');p.wait_for_timeout(500);assert abs(letters()-was)<.05,(was,letters())
    for i,part in ((0,-1),(1,0)):
      x,y,id=p.evaluate("([i,part])=>{const id=paperMarks().notes.filter(n=>n.shape==='box')[i].id,b=[...$$(`.pdfMarks [data-note=\"${id}\"]`)].at(part).getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2,id]}",[i,part]);p.mouse.move(x,y);assert p.evaluate("[...$$('.besideNote.near')].map(e=>e.dataset.note)")==[id]
    p.mouse.move(5,5)
    # The side can be folded away for larger letters. The next paper opens like that.
    small=letters();wide=reader.locator('.pdfWide');wide.click();until("$('#pdfReader.cover')&&$$('.besideNote').length===5");p.wait_for_timeout(500);assert p.evaluate("reader.room.open")>0 and p.evaluate(outside)==[False]*4 and letters()>=small and p.evaluate(crossed)==4,(small,letters(),p.evaluate(outside));shot('narrowwide')
    until('prefs.paperWide===true');reader.locator('.pdfClose').click();boxed('stiff.pdf');assert reader.get_attribute('class').split().count('cover')==1;wide.click();until("!$('#pdfReader.cover')")
    # A copy is wider, with the comments outside of what the page was. One that cannot be has them where nothing else is.
    copy='''async()=>{const {bytes,lost}=await paperCopy(paperHere(),paperMarks().notes),task=pdfLoad(await pdfLib(),{data:bytes}),page=await(await task.promise).getPage(1),stamps=(await page.getAnnotations()).filter(a=>a.subtype==='Stamp').map(a=>a.rect),xs=(await page.getTextContent()).items.flatMap(i=>i.str.trim()?[i.transform[4],i.transform[4]+i.width]:[]),view=page.view;task.destroy();
      return [lost,view,stamps.length,stamps.every(r=>(r[0]>Math.max(...xs)||r[2]<Math.min(...xs))&&r[0]>=view[0]&&r[2]<=view[2])]}'''
    got=p.evaluate(copy);assert got[0]==0 and got[1]==[0,0,595,842] and got[3],got;reader.locator('.pdfClose').click();boxed('cropped.pdf');got=p.evaluate(copy);assert got[0]==0 and got[1]==[20,0,575,842] and got[3],got
    reader.locator('.pdfClose').click();line('narrow.pdf').click();until("$$('.pdfPen path').length===5");got=p.evaluate(copy);assert got[0]==0 and got[1]==[-122,0,749,842] and got[2:]==[5,True],got
    # The columns of a paper move apart for the comments on its boxes, with their words and links, so that each column has
    # its comments to the right. What stands over both of them stays in the middle of the page.
    (tmp/'between.pdf').write_bytes(between);reader.locator('.pdfClose').click();p.set_input_files('#files',str(tmp/'between.pdf'));until('draft.files.length===13&&saved===version');line('between.pdf').click()
    until("$$('.page[data-page-number=\"1\"] .textLayer span').length>60&&$('.annotationLayer section')");assert p.evaluate("$$('.page.open').length")==0
    p.evaluate('''text=>{const paper=paperHere();[[1,'왼쪽 단의 메모'],[6,'오른쪽 단의 메모']].forEach(([k,said],i)=>addNote(paper,'상자',pdfPassage(paper,{text,page:1},k)+'\\n\\n'+said,'box'+(i+1)));notesChanged()}''',' '.join(dense))
    apart='''()=>{const page=$('.page[data-page-number="1"]'),canvas=page.querySelector('canvas'),base=pageBox(page),k=canvas.width/base.width,look=canvas.getContext('2d'),dark=r=>{const {data}=look.getImageData((r.left-base.left)*k,(r.top-base.top)*k,Math.max(1,(r.right-r.left)*k),Math.max(1,(r.bottom-r.top)*k));let n=0;for(let i=0;i<data.length;i+=4)n+=data[i]<128;return n/(data.length/4)};
      const spans=[...page.querySelectorAll('.textLayer span')].filter(s=>s.textContent.trim()).map(s=>[s.textContent,s.getBoundingClientRect()]),lines=spans.filter(([t])=>!t.startsWith('A Title')),half=base.left+base.width/2,left=Math.max(...lines.map(([,r])=>r).filter(r=>r.left<half-60).map(r=>r.right)),right=Math.min(...lines.map(([,r])=>r).filter(r=>r.left>=half-60).map(r=>r.left)),edge=Math.max(...lines.map(([,r])=>r.right)),title=spans.find(([t])=>t.startsWith('A Title'))[1],[link,address]=['section:not([data-annotation-id^=inferred])','[data-annotation-id^=inferred]'].map(s=>page.querySelector('.annotationLayer '+s).getBoundingClientRect()),said=spans.find(([t])=>t.startsWith('See https'))[1],box=[...page.querySelectorAll('.pdfMarks [data-note]')].at(-1)?.getBoundingClientRect(),notes=[...page.querySelectorAll('.besideNote')].map(n=>n.getBoundingClientRect());
      return {open:page.classList.contains('open'),gap:right-left,words:spans.filter(([,r])=>dark(r)<.03).length,middle:dark({left:left+4,right:right-4,top:lines[0][1].top,bottom:lines.at(-1)[1].bottom}),title:Math.abs((title.left+title.right)/2-half)/base.width,link:Math.abs(link.left-right),address:Math.abs(address.right-said.right),box:box&&Math.abs(box.left-right),notes:notes.length===2&&notes[0].left>left&&notes[0].left-left<30&&notes[0].right<right&&notes[1].left>edge&&notes[1].left-edge<40&&notes[1].right<=page.getBoundingClientRect().right+1}}'''
    until("$$('.page.open').length===1&&$$('.besideNote').length===2");p.wait_for_timeout(600);got=p.evaluate(apart);shot('between')
    # The field for a comment lies where the comment stands.
    assert p.evaluate("()=>[0,1].every(i=>{const n=paperMarks().notes[i],at=$(`.besideNote[data-note=\"${n.id}\"]`).getBoundingClientRect().left;editNote(n.id);const off=Math.abs($('#pdfReader > .noteCard').getBoundingClientRect().left-at);openNote('');return off<60})")
    fine=lambda g:g['open'] and g['gap']>120 and g['words']==0 and g['middle']==0 and g['title']<.03 and g['link']<4 and g['address']<4 and g['box']<4 and g['notes'];assert fine(got),got
    # pdf.js finds the addresses in the text when the page is drawn, here with its middle open already.
    reader.locator('.pdfClose').click();line('between.pdf').click();until("$$('.page.open').length===1&&$('[data-annotation-id^=inferred]')");p.wait_for_timeout(600);got=p.evaluate(apart);assert fine(got),got
    choose_scale('125%');p.wait_for_timeout(900);got=p.evaluate(apart);assert fine(got),got
    choose_scale('한 쪽 전체 보기');p.wait_for_timeout(900);was=p.evaluate("reader.room.open");assert p.evaluate("()=>{const page=$('.page.open'),{box}=reader;return page.offsetHeight>box.clientHeight*.9||page.offsetWidth>box.clientWidth*.9}");p.set_viewport_size(dict(width=1300,height=900));p.wait_for_timeout(900);got=p.evaluate(apart);assert fine(got) and p.evaluate("reader.room.open")<was,(got,was)
    p.set_viewport_size(dict(width=1440,height=900));choose_scale('창 너비에 맞추기');p.evaluate("paperMarks().notes.map(n=>n.id).forEach(id=>dropNote(id))");until("!$('.page.open')&&!$('.besideNote')");p.wait_for_timeout(900);got=p.evaluate(apart);assert got['gap']<60 and got['words']==0,got
    # A table in a paper of one column is not taken for two.
    assert p.evaluate("()=>{const row=(y,...cells)=>cells.map(([left,right])=>({left,right,top:y-8,bottom:y+2})),rows=(n,y,...cells)=>Array.from({length:n},(_,i)=>row(y+12*i,...cells)).flat();return [columnsOf([...rows(30,60,[72,540]),...rows(12,440,[72,290],[320,540])],612),columnsOf([...rows(6,60,[72,540]),...rows(40,140,[54,297],[315,558])],612)?.both]}")==[None,True]
    # What was written on a paper can be read after the paper was taken off the journal.
    reader.locator('.pdfClose').click();p.evaluate("()=>{draft.files=draft.files.filter(f=>f.name!=='stiff.pdf');mark();drawDayNotes()}");until('saved===version')
    p.locator('#dayNotes .paperRow',has_text='stiff.pdf').click();said=p.locator('.modal',has_text='stiff.pdf');assert said.locator('.noteRow').count()==5 and '3번 문장에 대한 메모' in said.inner_text();shot('lostpaper');p.keyboard.press('Escape')
    # Closed by the keyboard, a paper gives it back to its row in the list. Another project on the left ends the reading.
    p.evaluate("()=>{draft.projects=[state.projects[0].id];mark();return saveNow()}");p.evaluate("()=>{filter=state.projects[0].id;openProject()}");row=p.locator('#archive a:not(.icon)',has_text='narrow.pdf');row.locator('.sheet > img').wait_for();row.focus();p.keyboard.press('Enter');until('reader?.viewer?.pagesCount');p.keyboard.press('Escape')
    until("!reader&&document.activeElement.textContent.includes('narrow.pdf')");row.click();until('reader?.viewer?.pagesCount');p.evaluate("$$('#side [data-a=filter]')[[...$$('#side [data-a=filter]')].findIndex(b=>b.dataset.v===state.projects[1].id)].click()");until("!reader&&view==='project'&&filter===state.projects[1].id");p.evaluate("()=>{filter='';goView('home')}")

    # Attachment removal keeps notes by default; opting in removes only this PDF's notes on every day.
    first_day,second_day='2010-01-01','2010-01-02'
    p.evaluate('d=>goDate(d)',first_day)
    (tmp/'remove.pdf').write_bytes(pdf([['Optional annotation removal']]))
    p.set_input_files('#files',str(tmp/'remove.pdf'));until('draft.files.length===1&&saved===version')
    remove_file=p.evaluate('draft.files[0]');remove_sha=remove_file['sha256'][:12]
    p.evaluate("async ([d,f])=>{state=(await api('reuse',{id:f.id,date:d,where:selected})).state}",[second_day,remove_file])
    p.evaluate("""async ([d,s])=>{
      for (const [i,day] of [selected,d].entries()) {
        const v=dayDraft(day);
        v.work='keep journal';
        v.parts.push({id:`note-${s}-00000000000${i}`,title:'핵심',text:'PDF comment'},
          {id:'memo',title:'별도 메모',text:'keep memo'},
          {id:'outline-all',title:'목차',text:'keep outline'},
          {id:'note-ffffffffffff-000000000001',title:'다른 PDF',text:'keep other PDF'});
      }
      version++;await saveNow();drawBook();
    }""",[second_day,remove_sha])
    p.locator('#book [data-a=rmfile]').click();choice=p.locator('#withFileNotes')
    assert not choice.is_checked() and '주석 2개도 함께 삭제' in p.locator('.modal').inner_text()
    assert '다른 날짜에 남은 같은 PDF에서도' in p.locator('.modal').inner_text()
    shot('remove-with-notes')
    choice.check();p.keyboard.press('Escape');assert p.evaluate('draft.files.length')==1
    p.locator('#book [data-a=rmfile]').click();assert not choice.is_checked()
    p.locator('.modal [data-a=unbind]').click();p.locator('.modal').wait_for(state='detached')
    assert p.evaluate('f=>fileNotes(f).length',remove_file)==2 and p.evaluate('draft.files.length')==0
    # Reattach, then preserve unsaved text on both dates while removing the PDF-specific notes.
    p.evaluate("async ([d,f])=>{const other=entry(d).files.find(x=>materialID(x)===materialID(f));state=(await api('reuse',{id:other.id,date:selected,where:d})).state;resetDraft();drawBook()}",[second_day,remove_file])
    p.evaluate("d=>{draft.work='unsaved journal';dayDraft(d).parts.find(p=>p.id==='memo').text='unsaved other day';version++}",second_day)
    p.locator('#book [data-a=rmfile]').click();choice.check();p.locator('.modal [data-a=unbind]').click();p.locator('.modal').wait_for(state='detached')
    result=p.evaluate("async ds=>{const s=(await api('status')).state;return ds.map(d=>s.entries[d])}",[first_day,second_day])
    assert result[0]['work']=='unsaved journal' and not result[0].get('files')
    assert len(result[1]['files'])==1 and result[1]['work']=='keep journal'
    for i,v in enumerate(result):
      parts={x['id']:x['text'] for x in v['parts']}
      assert parts=={'memo':'unsaved other day' if i else 'keep memo','outline-all':'keep outline','note-ffffffffffff-000000000001':'keep other PDF'},parts

    # A shared post's file opens without joining the journal, its bytes checked against its sha256.
    p.route('**/api/peek',lambda r:r.fulfill(body=paper,content_type='application/octet-stream'))
    p.evaluate("""([sha,size])=>{app.demo=false;setTeam({me:'me',people:{me:{id:'me',nick:'나'}},edges:[],rooms:{r:{id:'r',name:'공간',mode:'group',owner:'me',people:['me'],posts:[
      {id:'p',date:dayNow(),author:'me',created:new Date().toISOString(),files:[{id:'f',name:'shared.pdf',kind:'paper',size,sha256:sha}]}]}}});
      view='spaces';spaceID='r';spaceTab='log';render()}""",[hashlib.sha256(paper).hexdigest(),len(paper)])
    shared=p.locator('[data-shared-pdf]');shared.hover();card.locator('canvas').wait_for();p.mouse.move(5,5);card.wait_for(state='detached')
    shared.click();p.locator('#pdfReader.cover .textLayer span').first.wait_for();shot('shared')
    assert p.evaluate("$('.pdfSel .quote')!==null");reader.locator('.pdfMore').click();assert p.locator('.modal.menu [data-pdf]').inner_text()=='내 일지에 저장';p.keyboard.press('Escape')
    reader.locator('.pdfClose').click();assert workers(0)
    print(f'first page {first:.2f}s; {len(big)/1e6:.1f} MB, 300 pages: first page {opened:.2f}s after {read/1e6:.2f} MB, page 250 in {jump:.2f}s')
    assert not errors,errors
  finally:app.terminate()
print('PDF hover, reader, quotes, notes, questions, narrow layouts OK')
