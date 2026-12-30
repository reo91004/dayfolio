"""Papers inside the app: the card under the pointer, the reader, and quotes from a paper in the journal."""
import hashlib,os,random,subprocess,tempfile,time
from pathlib import Path
from playwright.sync_api import sync_playwright

def pdf(pages,outline=(),link=None,pad=0,locked=False):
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
            ops+=b'BT /%s 14 Tf 60 %d Td %s Tj ET\n'%(font.encode(),760-j*24,s)
        ops+=b'%'+bytes(rand.choices(range(97,123),k=pad))+b'\n'
        content=add(stream(ops));annots=''
        if link and i==0:
            a=add(f'<< /Type /Annot /Subtype /Link /Rect [60 600 300 630] /Border [0 0 0] /Dest [{kids[link-1]} 0 R /Fit] >>')
            annots=f'/Annots [{a} 0 R]'
        objs[kids[i]-1]=f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 {latin} 0 R /F2 {korean} 0 R >> >> /Contents {content} 0 R {annots} >>'.encode()
    root='<< /Type /Catalog /Pages 2 0 R'
    if outline:
        top=add('');items=[add('') for _ in outline]
        for k,(title,page) in enumerate(outline):
            near=(f'/Prev {items[k-1]} 0 R ' if k else '')+(f'/Next {items[k+1]} 0 R ' if k+1<len(items) else '')
            objs[items[k]-1]=f'<< /Title <FEFF{title.encode("utf-16-be").hex()}> /Parent {top} 0 R {near}/Dest [{kids[page-1]} 0 R /Fit] >>'.encode()
        objs[top-1]=f'<< /Type /Outlines /First {items[0]} 0 R /Last {items[-1]} 0 R /Count {len(items)} >>'.encode()
        root+=f' /Outlines {top} 0 R'
    objs[0]=(root+' >>').encode()
    objs[1]=f'<< /Type /Pages /Count {len(pages)} /Kids [{" ".join(f"{k} 0 R" for k in kids)}] >>'.encode()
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

# The update check asks GitHub, which may refuse. No font of the test's Korean is installed everywhere, and pdf.js
# tells how it tries to repair the broken file and to open the locked one.
# The last ones: pdf.js gave up a page that was scrolled past, which is drawn again when it is shown, or one that
# was still on its way when the reader was closed.
def expected(m):return 'api/update' in m.location.get('url','') or any(w in m.text for w in ('system font','Indexing all','password','Worker task was terminated','#injectLinkAnnotations: Error: `render` method must be called','Transport destroyed','pdfPage is not loaded'))

paper=pdf([['A study of efficient ma-','chine learning','[3 쪽으로]'],['연구 방법: 무작위 시드를 고정하고 다섯 번 반복한다.','Results were reproduced on two machines.'],
    ['3 쪽의 실험 결과']]+[[f'page {n}','연구 노트'] for n in range(4,9)],outline=[('서론',1),('실험',3),('부록',7)],link=3)
big=pdf([[f'Section {n}','연구 결과를 정리한 쪽'] for n in range(1,301)],pad=40000)

with tempfile.TemporaryDirectory() as tmp,sync_playwright() as api:
  tmp=Path(tmp);files={'paper.pdf':paper,'big.pdf':big,'broken.pdf':b'%PDF-1.7\nnot a paper',
  'hollow.pdf':b'%PDF-1.7\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n','locked.pdf':pdf([['secret']],locked=True)}
  for name,data in files.items():(tmp/name).write_bytes(data)
  app=subprocess.Popen([os.environ['DAYFOLIO_BIN'],'--no-open'],env={**os.environ,'DAYFOLIO_HOME':str(tmp/'data')},stdout=subprocess.PIPE)
  try:
    webkit=os.environ.get('BROWSER_ENGINE')=='webkit'
    browser=api.webkit.launch() if webkit else api.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--no-zygote','--disable-dev-shm-usage'])
    p=browser.new_page(viewport=dict(width=1280,height=860),locale='ko-KR',device_scale_factor=2);p.set_default_timeout(16000)
    errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.on('console',lambda m:(m.type=='error' or 'Warning:' in m.text) and not expected(m) and errors.append(m.text))
    requests=[];p.on('request',lambda r:requests.append(r.url))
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
    p.set_input_files('#files',[str(tmp/n) for n in files]);until('draft.files.length===5&&saved===version');p.locator('.lock').wait_for(state='detached')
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
    # Saving the page leaves a zoom that waits to be saved alone.
    assert p.evaluate("async()=>{prefs.zoom=1.3;pdfRemember();await new Promise(r=>setTimeout(r,500));const z=prefs.zoom;delete prefs.zoom;return z}")==1.3
    fit=scale();reader.locator('.pdfZoom .in').click();until("s=>parseInt($('.pdfScale').textContent)>s",fit);reader.locator('.pdfScale').click();until("s=>parseInt($('.pdfScale').textContent)===s",fit)
    p.locator('.pdfScroll').focus();p.keyboard.press('ControlOrMeta+=');until("s=>parseInt($('.pdfScale').textContent)>s",fit);p.keyboard.press('ControlOrMeta+0');until("s=>parseInt($('.pdfScale').textContent)===s",fit)
    p.evaluate("$('.pdfScroll').dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-60,bubbles:true,cancelable:true,clientX:300,clientY:400}))");until("s=>parseInt($('.pdfScale').textContent)>s",fit);reader.locator('.pdfScale').click()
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
    p.locator('.pdfSel .quote').click();until('saved===version')
    sha=hashlib.sha256(paper).hexdigest()[:12]
    want=f'> A study of efficient machine learning\n> [paper.pdf 1쪽](#pdf-{sha}-1)\n';got=p.evaluate("$('#learn').value");assert got==want,(got,want,errors)
    p.locator('.pdfMarks i').first.wait_for();assert p.locator('.pdfMarks i').count()>=2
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
    p.click('#work .cm-content');p.evaluate(choose,[2,'Results','Results']);p.locator('.pdfSel .quoteTo').click();p.locator('[data-to="learn"]').click();until('saved===version')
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
    p.evaluate("goView('archive')");p.locator('#archive a.grow',has_text='paper.pdf').click();p.locator('#pdfReader.cover .textLayer span').first.wait_for();shot('archive')
    reader.locator('.pdfMore').click();assert p.locator('.modal.menu [data-pdf]').count()==2;shot('more');p.keyboard.press('Escape');assert reader.count()==1
    reader.locator('.pdfClose').click();p.evaluate("goView('home')")

    for name,words in (('broken.pdf','손상'),('hollow.pdf','손상'),('locked.pdf','암호')):
      line(name).click();p.locator('.pdfState.failed').wait_for();assert words in p.locator('.pdfState').inner_text(),p.locator('.pdfState').inner_text()
      assert p.locator('.pdfState button').inner_text()=='다른 앱으로 열기';shot(name[:-4]);reader.locator('.pdfClose').click()

    # A long paper: the first page needs only a part of the file, and far pages are dropped.
    ranged=[];p.on('response',lambda r:r.status==206 and ranged.append(int(r.headers['content-length'])))
    t=time.time();line('big.pdf').click();p.locator('#pdfReader .page[data-page-number="1"] .textLayer span').first.wait_for();opened=time.time()-t
    read=sum(ranged);assert ranged and read<len(big)/3,(read,len(big))
    t=time.time();field.fill('250');field.press('Enter');p.locator('.page[data-page-number="250"] .textLayer span').first.wait_for();jump=time.time()-t
    for n in range(1,31):field.fill(str(n*10));field.press('Enter');p.wait_for_timeout(60)
    assert p.locator('.pdfScroll canvas').count()<=24,p.locator('.pdfScroll canvas').count()
    reader.locator('.pdfClose').click();assert workers(0)

    # A shared post's file opens without joining the journal, its bytes checked against its sha256.
    p.route('**/api/peek',lambda r:r.fulfill(body=paper,content_type='application/octet-stream'))
    p.evaluate("""([sha,size])=>{app.demo=false;setTeam({me:'me',people:{me:{id:'me',nick:'나'}},edges:[],rooms:{r:{id:'r',name:'공간',mode:'group',owner:'me',people:['me'],posts:[
      {id:'p',date:selected,author:'me',created:new Date().toISOString(),files:[{id:'f',name:'shared.pdf',kind:'paper',size,sha256:sha}]}]}}});
      view='spaces';spaceID='r';spaceTab='log';render()}""",[hashlib.sha256(paper).hexdigest(),len(paper)])
    shared=p.locator('[data-shared-pdf]');shared.hover();card.locator('canvas').wait_for();p.mouse.move(5,5);card.wait_for(state='detached')
    shared.click();p.locator('#pdfReader.cover .textLayer span').first.wait_for();shot('shared')
    assert p.evaluate("$('.pdfSel .quote')!==null");reader.locator('.pdfMore').click();assert p.locator('.modal.menu [data-pdf]').inner_text()=='내 일지에 저장';p.keyboard.press('Escape')
    reader.locator('.pdfClose').click();assert workers(0)
    print(f'first page {first:.2f}s; {len(big)/1e6:.1f} MB, 300 pages: first page {opened:.2f}s after {read/1e6:.2f} MB, page 250 in {jump:.2f}s')
    assert not errors,errors
  finally:app.terminate()
print('PDF hover, reader, quotes, narrow layouts OK')
