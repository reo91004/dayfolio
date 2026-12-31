"""Word and Hangul documents inside the app: the same reader as a paper, and nothing that a document could do.
sample.hwp was made for this test with rhwp: two pages with a table, a picture and an equation."""
import hashlib,io,os,struct,subprocess,tempfile,time,zipfile,zlib
from pathlib import Path
from playwright.sync_api import sync_playwright

def png(w=60,h=40):
    chunk=lambda t,d:struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d))
    rows=b''.join(b'\0'+b''.join(bytes((20,120,100+x*2)) for x in range(w)) for _ in range(h))
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(rows))+chunk(b'IEND',b'')
def zipped(parts):
    out=io.BytesIO()
    with zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED) as z:
        for name,data in parts.items():z.writestr(name,data)
    return out.getvalue()

OFFICE='http://schemas.openxmlformats.org/officeDocument/2006'
def relations(rows):
    return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+''.join(f'''<Relationship Id="{i}" Type="{OFFICE}/relationships/{kind}" Target="{to}" TargetMode="{'External' if outside else 'Internal'}"/>''' for i,kind,to,outside in rows)+'</Relationships>'
def docx(body,rels=(),parts={},styles='',numbering=''):
    space=f'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="{OFFICE}/relationships" xmlns:m="{OFFICE}/math" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:v="urn:schemas-microsoft-com:vml"'
    return zipped({'[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>',
        '_rels/.rels':relations([('r0','officeDocument','word/document.xml',False)]),
        'word/_rels/document.xml.rels':relations([('s','styles','styles.xml',False),('n','numbering','numbering.xml',False),*rels]),
        'word/styles.xml':f'<w:styles {space}>{styles}</w:styles>','word/numbering.xml':f'<w:numbering {space}>{numbering}</w:numbering>',
        'word/document.xml':f'<w:document {space}><w:body>{body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>',**parts})
def par(*runs,props=''):return f'<w:p><w:pPr>{props}</w:pPr>'+''.join(r if r.startswith('<') else text(r) for r in runs)+'</w:p>'
def text(t,props='<w:rFonts w:ascii="맑은 고딕" w:eastAsia="맑은 고딕" w:hAnsi="맑은 고딕"/><w:sz w:val="22"/>'):return f'<w:r><w:rPr>{props}</w:rPr><w:t xml:space="preserve">{t}</w:t></w:r>'
def picture(rel):return f'<w:r><w:drawing><wp:inline><wp:extent cx="1143000" cy="762000"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="{rel}"/></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1143000" cy="762000"/></a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
def cells(*rows):
    edge=''.join(f'<w:{s} w:val="single" w:sz="4" w:color="444444"/>' for s in ('top','left','bottom','right','insideH','insideV'))
    return f'<w:tbl><w:tblPr><w:tblBorders>{edge}</w:tblBorders></w:tblPr><w:tblGrid>'+'<w:gridCol w:w="4500"/>'*len(rows[0])+'</w:tblGrid>'+''.join('<w:tr>'+''.join(f'<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>{par(c)}</w:tc>' for c in row)+'</w:tr>' for row in rows)+'</w:tbl>'

report=docx(
    par('실험 결과 보고서',props='<w:pStyle w:val="Title1"/>')+par('무작위 시드를 고정하고 ','다섯 번 반복해 평균을 구했다.')
    +par('첫째 조건',props='<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>')+cells(['항목','결과'],['정확도','0.93'])+par('그림 1. ',picture('p'))
    +par('식 1. ','<m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath>')
    +par('<w:hyperlink r:id="web">'+text('자료 주소')+'</w:hyperlink>',' ','<w:hyperlink w:anchor="overlay">'+text('부록으로')+'</w:hyperlink>')
    +'<w:p><w:r><w:lastRenderedPageBreak/><w:t>둘째 쪽</w:t></w:r></w:p>'+par('<w:bookmarkStart w:id="1" w:name="overlay"/>','부록','<w:bookmarkEnd w:id="1"/>'),
    rels=[('p','image','media/image1.png',False),('web','hyperlink','https://example.org/data',True)],parts={'word/media/image1.png':png()},
    styles='<w:style w:type="paragraph" w:styleId="Title1"><w:name w:val="Title"/><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>',
    numbering='<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="&#xF0B7;"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/></w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>')

# Everything a document could try: scripts, addresses in every place that takes one, styles for the app, names of the app.
AWAY='http://127.0.0.1:9/'
hostile=docx(
    par('본문은 보인다')+par(*('<w:hyperlink r:id="%s">'%i+text(i)+'</w:hyperlink>' for i in ('script','file','data','own')))
    +par(picture('away'),picture('html'))+'<w:altChunk r:id="chunk"/>'
    +par(text('색',f'<w:color w:val="red;background:url({AWAY}color)"/><w:rFonts w:ascii="x&quot;;background-image:url({AWAY}font);--y:&quot;"/><w:shd w:val="clear" w:fill="fff;background:url({AWAY}fill)"/>'),props='<w:pStyle w:val="Evil"/>')
    +par('<w:bookmarkStart w:id="1" w:name="overlay"/>','<w:bookmarkEnd w:id="1"/>','<w:bookmarkStart w:id="2" w:name="postText"/>')
    +par(f'<w:r><w:pict><v:rect style="position:fixed;top:0;left:0;width:4000px;height:4000px;z-index:99999;background:url({AWAY}vml)" fillcolor="url({AWAY}paint)"/><v:shape style="width:9pt;height:9pt"><v:imagedata r:id="away"/></v:shape></w:pict></w:r>'),
    rels=[('script','hyperlink','javascript:document.title=1',True),('file','hyperlink','file:///etc/hosts',True),('data','hyperlink','data:text/html,x',True),('own','hyperlink','nudge',True),
        ('away','image',AWAY+'picture.png',True),('html','image','media/x.html',False),('chunk','aFChunk','chunk.html',False),('t','attachedTemplate',AWAY+'template.dotm',True)],
    parts={'word/chunk.html':f'<script>parent.document.title="1"</script><img src="{AWAY}chunk">','word/media/x.html':'<script>1</script>',
        'word/theme/theme1.xml':'<x/>'},
    styles=f'<w:style w:type="paragraph" w:styleId="Evil"><w:name w:val="Evil"/><w:rPr><w:color w:val="red}} body{{display:none}} #shell{{display:none}} @import url({AWAY}import); @font-face{{font-family:Pretendard;src:url({AWAY}face)}} .docx p{{background:url({AWAY}rule)}} .a{{color:red"/></w:rPr></w:style>')

NS=' '.join(f'xmlns:{k}="http://www.hancom.co.kr/hwpml/2011/{v}"' for k,v in dict(hp='paragraph',hs='section',hc='core',hh='head').items())
def hwpx(*paragraphs,parts={}):
    """A Hangul document of the newer kind, with the least that says how it looks."""
    line='<hh:{0} type="SOLID" width="0.12 mm" color="#000000"/>'.format
    head=f'''<hh:head {NS} version="1.2" secCnt="1"><hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/><hh:refList>
      <hh:fontfaces itemCnt="1"><hh:fontface lang="HANGUL" fontCnt="1"><hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"/></hh:fontface></hh:fontfaces>
      <hh:borderFills itemCnt="1"><hh:borderFill id="1">{"".join(map(line,("leftBorder","rightBorder","topBorder","bottomBorder")))}</hh:borderFill></hh:borderFills>
      <hh:charProperties itemCnt="1"><hh:charPr id="0" height="1200" textColor="#000000"/></hh:charProperties>
      <hh:paraProperties itemCnt="1"><hh:paraPr id="0"><hh:align horizontal="JUSTIFY" vertical="BASELINE"/><hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>'''
    page='<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84186"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr>'
    section=''.join(f'<hp:p id="{i}" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">{page if not i else ""}{p}</hp:run></hp:p>' for i,p in enumerate(paragraphs))
    return zipped({'mimetype':'application/hwp+zip','version.xml':'<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" major="5" minor="1" micro="0" buildNumber="1" xmlVersion="1.2"/>',
        'Contents/content.hpf':'<opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="image1" href="BinData/image1.png" media-type="image/png" isEmbeded="1"/></opf:manifest><opf:spine><opf:itemref idref="header"/><opf:itemref idref="section0"/></opf:spine></opf:package>',
        'Contents/header.xml':head,'Contents/section0.xml':f'<hs:sec {NS}>{section}</hs:sec>',**parts})
def hwpcells(*rows):
    width,height=41954//len(rows[0]),1700
    one=lambda r,c,t:f'<hp:tc borderFillIDRef="1"><hp:subList vertAlign="CENTER"><hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>{t}</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="{c}" rowAddr="{r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="{width}" height="{height}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc>'
    return f'<hp:tbl id="1" textWrap="TOP_AND_BOTTOM" rowCnt="{len(rows)}" colCnt="{len(rows[0])}" borderFillIDRef="1"><hp:sz width="41954" widthRelTo="ABSOLUTE" height="{height*len(rows)}" heightRelTo="ABSOLUTE"/><hp:pos treatAsChar="1" vertRelTo="PARA" horzRelTo="PARA"/>'+''.join('<hp:tr>'+''.join(one(r,c,t) for c,t in enumerate(row))+'</hp:tr>' for r,row in enumerate(rows))+'</hp:tbl>'
hwppicture='<hp:pic id="2" textWrap="TOP_AND_BOTTOM"><hp:orgSz width="9000" height="6000"/><hp:curSz width="9000" height="6000"/><hp:imgClip left="0" right="4500" top="0" bottom="3000"/><hp:imgDim dimwidth="4500" dimheight="3000"/><hc:img binaryItemIDRef="image1" bright="0" contrast="0" effect="REAL_PIC"/><hp:sz width="9000" widthRelTo="ABSOLUTE" height="6000" heightRelTo="ABSOLUTE"/><hp:pos treatAsChar="1" vertRelTo="PARA" horzRelTo="PARA"/></hp:pic>'
note=hwpx('<hp:t>새 형식의 한글 문서</hp:t>',hwpcells(['조건','횟수'],['기준','다섯 번']),hwppicture,parts={'BinData/image1.png':png()})

sample=(Path(__file__).parent/'sample.hwp').read_bytes()
bomb=b'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'+b' '*(60<<20)
files={'report.docx':report,'sample.hwp':sample,'note.hwpx':note,'hostile.docx':hostile,'broken.docx':b'not a document','cut.docx':report[:len(report)//2],'locked.docx':bytes.fromhex('d0cf11e0a1b11ae1')+bytes(2000),
  'bomb.docx':docx('',parts={'word/document.xml':bomb}),'long.docx':docx(par('가나 '*60000)),'broken.hwp':sample[:6000],'empty.hwpx':zipped({'mimetype':'application/hwp+zip'}),'old.doc':b'old'}

with tempfile.TemporaryDirectory() as tmp,sync_playwright() as api:
  tmp=Path(tmp)
  for name,data in files.items():(tmp/name).write_bytes(data)
  app=subprocess.Popen([os.environ['DAYFOLIO_BIN'],'--no-open'],env={**os.environ,'DAYFOLIO_HOME':str(tmp/'data')},stdout=subprocess.PIPE)
  try:
    webkit=os.environ.get('BROWSER_ENGINE')=='webkit'
    browser=api.webkit.launch() if webkit else api.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--no-zygote','--disable-dev-shm-usage'])
    p=browser.new_page(viewport=dict(width=1440,height=900),locale='ko-KR',device_scale_factor=2);p.set_default_timeout(16000)
    # The update check asks GitHub, which may refuse. A file that cannot be read says why in the console.
    errors=[];p.on('pageerror',lambda e:errors.append(str(e)));p.on('console',lambda m:m.type=='error' and 'api/update' not in m.location.get('url','') and errors.append((m.text,m.location.get('url'))))
    requests=[];p.on('request',lambda r:requests.append(r.url))
    home=app.stdout.readline().decode().strip();p.goto(home);p.locator('#work .cm-content').wait_for()
    def shot(name):
      if os.getenv('SHOTS'):p.screenshot(path=f"{os.environ['SHOTS']}/{name}.png")
    def until(js,arg=None):
      for _ in range(150):
        if p.evaluate(js,arg):return
        p.wait_for_timeout(100)
      raise AssertionError((js,arg))
    def workers(n):
      for _ in range(50):
        if len(p.workers)==n:return True
        p.wait_for_timeout(100)
    p.set_input_files('#files',[str(tmp/n) for n in files]);until(f'draft.files.length==={len(files)}&&saved===version');p.locator('.lock').wait_for(state='detached')
    p.evaluate("savePrefs({dayFiles:true})") # the day's files stay unfolded through what follows
    line=lambda name:p.locator('#book .fileline a.grow',has_text=name)
    reader=p.locator('#pdfReader');words=reader.locator('.docText')
    def close():reader.locator('.pdfClose').click();assert reader.count()==0
    # Selects from one text to the end of another, as a drag would.
    choose="""([a,b])=>{const walk=document.createTreeWalker(document.querySelector('.docPages'),NodeFilter.SHOW_TEXT),r=document.createRange();let n,on;
      while(n=walk.nextNode()){if(!on&&n.data.includes(a)&&n.parentElement.localName!=='style')on=1,r.setStart(n,n.data.indexOf(a));if(on&&n.data.includes(b)){r.setEnd(n,n.data.indexOf(b)+b.length);break}}
      document.querySelector('.pdfScroll').focus();getSelection().removeAllRanges();getSelection().addRange(r);document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}))}"""
    assert not any('/documents/' in u for u in requests),'the libraries load with the first document only'

    # A pointer over a document shows no card, which is a first look at a PDF. The click opens it beside the day.
    line('report.docx').hover();p.wait_for_timeout(600);assert p.locator('#pdfPeek').count()==0
    line('report.docx').click();words.first.wait_for();until("$('.pdfCount').textContent==='/ 2'")
    assert p.evaluate("document.body.classList.contains('pdfSplit')") and p.locator('#book').is_visible() and not any('documents/hwp' in u for u in requests),[u for u in requests if 'hwp' in u]
    inside=words.first.inner_text();assert all(t in inside for t in ('실험 결과 보고서','다섯 번 반복해','정확도','0.93')),inside
    assert words.first.locator('td').count()==4 and words.first.locator('math mfrac').count()==1
    until("(i=>i.complete&&i.naturalWidth===60)(document.querySelector('.docText img'))")
    assert p.evaluate("getComputedStyle(document.querySelector('.docText p[class*=docx-num]'),'::before').content").startswith('"•')
    assert p.evaluate("(a=>[a.href,a.target,a.rel])([...document.querySelectorAll('.docText a')][0])")==['https://example.org/data','_blank','noopener noreferrer nofollow']
    p.wait_for_timeout(300);shot('docx')
    # The page fills the width, and is sized with the buttons, the keys and the wheel. The app keeps its own size.
    scale=lambda:int(reader.locator('.pdfScale').inner_text()[:-1]);fit=scale()
    assert abs(p.evaluate("$('.pdfScroll').clientWidth-document.querySelector('.docPage').getBoundingClientRect().width")-24)<2
    reader.locator('.pdfZoom .in').click();assert scale()>fit;p.locator('.pdfScroll').focus();p.keyboard.press('ControlOrMeta+-');p.keyboard.press('ControlOrMeta+-');assert scale()<fit
    p.keyboard.press('ControlOrMeta+0');assert scale()==fit
    p.evaluate("$('.pdfScroll').dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-60,bubbles:true,cancelable:true,clientX:500,clientY:400}))");assert scale()>fit and not p.evaluate('prefs.zoom')
    # A document has no body to fit, and takes the other choices of the scale.
    reader.locator('.pdfScale').click();assert p.locator('.modal.menu [data-scale]').count()==7 and p.locator('.modal.menu [data-scale="text"]').count()==0;p.locator('.modal.menu [data-scale="1.5"]').click();assert scale()==150
    reader.locator('.pdfScale').click();p.locator('.modal.menu [data-scale="page-width"]').click();assert scale()==fit
    # The whole page, also the first one with the notice above it.
    p.evaluate("$('.pdfScroll').scrollTop=400");reader.locator('.pdfScale').click();p.locator('.modal.menu [data-scale="page-fit"]').click();p.wait_for_timeout(200)
    seen=p.evaluate("(()=>{const b=$('.pdfScroll').getBoundingClientRect(),q=$('.docPage').getBoundingClientRect();return [q.top-b.top,b.bottom-q.bottom]})()");assert min(seen)>=0,seen
    reader.locator('.pdfScale').click();p.locator('.modal.menu [data-scale="page-width"]').click();assert scale()==fit;p.evaluate("$('.pdfScroll').scrollTop=0")
    # A link inside the document, and the page number that follows.
    p.locator('.docText a',has_text='부록으로').click();until("$('.pdfPage').value==='2'");assert len(p.context.pages)==1
    reader.locator('.pdfPage').fill('1');reader.locator('.pdfPage').press('Enter');until("$('.pdfScroll').scrollTop<60")
    # A passage is copied and quoted. Word knows no pages, so the quote names none.
    p.click('#work .cm-content');p.evaluate(choose,['무작위','구했다.']);p.locator('.pdfSel').wait_for();shot('docx-select')
    p.locator('.pdfSel .quote').click();until('saved===version');sha=hashlib.sha256(report).hexdigest()[:12]
    assert p.evaluate("$('#work').value")==f'> 무작위 시드를 고정하고 다섯 번 반복해 평균을 구했다.\n> [report.docx](#pdf-{sha}-1)\n',p.evaluate("$('#work').value")
    p.locator('.pdfMarks i').first.wait_for()
    # Notes are written on these documents as on papers.
    noted="(async()=>(await api('status')).state.entries[selected].parts.filter(onPaper).map(x=>x.text))()"
    p.evaluate(choose,['무작위','구했다.']);p.locator('.pdfSel .box').click();p.keyboard.type('메모');until('saved===version');p.keyboard.press('Escape')
    assert p.evaluate(noted)==[f'> 무작위 시드를 고정하고 다섯 번 반복해 평균을 구했다.\n> [report.docx](#pdf-{sha}-1)\n\n메모'],p.evaluate(noted)
    close();p.locator('#dayNotes .paperRow').click();p.locator('.pdfMarks [data-note].on').first.wait_for();assert '자리를' not in p.locator('.noteCard').inner_text();p.keyboard.press('Escape')
    close();p.locator('#work .mdA').click();p.locator('.pdfMarks i.hot').first.wait_for();close()

    # Hangul: read in a worker, the page as a picture with its text over it.
    line('sample.hwp').click();words.first.wait_for();until("$('.pdfCount').textContent==='/ 2'");assert workers(1)
    until("(i=>i.complete&&i.naturalWidth>700)(document.querySelector('.docPage img'))")
    inside=words.first.text_content();assert all(t in inside for t in ('연구 노트 견본','항목','결과','정확도','0.93','그림 1.')),inside
    p.wait_for_timeout(300);shot('hwp')
    # The text lies where the picture has it, at every size: the table's last cell, against the ink around it.
    where="(s=>{const a=[...document.querySelectorAll('.docText span')].find(e=>e.textContent===s).getBoundingClientRect(),b=document.querySelector('.docPage').getBoundingClientRect();return [(a.left-b.left)/b.width,(a.width)/b.width]})"
    left,wide=p.evaluate(where+"('0.93')");assert .5<left<.52 and .02<wide<.05,(left,wide)
    reader.locator('.pdfZoom .in').click();assert all(abs(a-b)<.002 for a,b in zip(p.evaluate(where+"('0.93')"),(left,wide)));reader.locator('.pdfScale').click();p.locator('.modal.menu [data-scale="page-width"]').click()
    # A sentence over two lines is one again.
    p.click('#learn .cm-content');p.evaluate(choose,['문장이','이어집니다.']);p.locator('.pdfSel').wait_for();p.wait_for_timeout(300);shot('hwp-select')
    p.locator('.pdfSel .quote').click();until('saved===version');sha=hashlib.sha256(sample).hexdigest()[:12]
    want=f'> 문장이 한 줄보다 길면 다음 줄로 넘어가고, 복사할 때는 다시 한 문장으로 이어집니다.\n> [sample.hwp 1쪽](#pdf-{sha}-1)\n';assert p.evaluate("$('#learn').value")==want,p.evaluate("$('#learn').value")
    p.locator('.pdfMarks i').first.wait_for();assert p.evaluate(choose+";",['연구 노트','견본']) is None and p.evaluate('pdfSelected().text')=='연구 노트 견본'
    p.evaluate(choose,['정확도','0.93']);assert p.evaluate('pdfSelected().text')=='정확도 0.93'
    p.locator('.pdfSel .mark').click();until('saved===version');assert p.evaluate(noted)[-1]==f'> 정확도 0.93\n> [sample.hwp 1쪽](#pdf-{sha}-1)',p.evaluate(noted)
    p.locator('.pdfMarks [data-note]').first.wait_for()
    reader.locator('.pdfPage').fill('2');reader.locator('.pdfPage').press('Enter');until("[...document.querySelectorAll('.docPage')][1].textContent.includes('둘째 쪽의 내용')")
    close();assert workers(0);until(f"prefs.pdfPages?.['{sha}']===2");line('sample.hwp').click();until("$('.pdfPage').value==='2'");close()
    line('note.hwpx').click();words.first.wait_for();inside=words.first.text_content();assert all(t in inside for t in ('새 형식의 한글 문서','조건','다섯 번')),inside
    assert '<image' in p.evaluate("async()=>{const w=new Worker('documents/hwp.js'),ask=m=>new Promise(r=>{w.onmessage=e=>r(e.data);w.postMessage(m)});await ask({file:new Uint8Array(await (await fetch(reader.paper.url)).arrayBuffer())});const {svg}=await ask({page:0});w.terminate();return svg}")
    p.wait_for_timeout(300);shot('hwpx');close()

    # A document that tries everything shows its text and does nothing else.
    line('hostile.docx').click();words.first.wait_for();assert '본문은 보인다' in words.first.inner_text();p.wait_for_timeout(500);shot('hostile')
    assert p.locator('#shell').is_visible() and p.evaluate("document.title.startsWith('Dayfolio')&&getComputedStyle(document.body).display!=='none'")
    left=p.evaluate("""()=>{const out=[];for(const e of document.querySelectorAll('.docPages *')){if(/^(script|iframe|object|embed|link|form|input|button)$/.test(e.localName))out.push(e.localName);
      for(const a of e.attributes)if(/^on|127\\.0\\.0\\.1:9\\/|javascript|file:/i.test(a.name+a.value))out.push(e.localName+' '+a.name+'='+a.value);
      if(e.localName==='a'&&e.hasAttribute('href'))out.push(e.outerHTML);if(e.id&&!e.id.startsWith('docx-'))out.push('#'+e.id);if(e.localName==='style'&&/0\\.1:9|body|shell|import|font-face/.test(e.textContent))out.push(e.textContent)}return out}""");assert not left,left
    # Nor does anything of it lie over the reader's own buttons.
    assert p.evaluate("(b=>{const r=b.getBoundingClientRect();return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))})($('.pdfClose'))");close()

    for name,said in (('broken.docx','손상'),('cut.docx','손상'),('locked.docx','암호'),('bomb.docx','너무 커서'),('long.docx','너무 커서'),('broken.hwp','손상'),('empty.hwpx','손상')):
      t=time.time();line(name).click();p.locator('.pdfState.failed').wait_for();took=time.time()-t
      assert said in p.locator('.pdfState').inner_text() and took<8,(name,p.locator('.pdfState').inner_text(),took)
      assert p.locator('.pdfState button').inner_text()=='다른 앱으로 열기';shot(name.replace('.','-')) if name=='broken.hwp' else None;close()
    assert workers(0)
    # Other kinds are saved as before.
    assert 'view=1' not in line('old.doc').get_attribute('href') and p.evaluate("!paperAt([...document.querySelectorAll('#book .fileline a.grow')].find(a=>a.textContent.includes('old.doc')))")

    # Half a screen and narrower: over the page, with the same way to the notes and back.
    for width in (720,480):
      p.set_viewport_size(dict(width=width,height=900))
      for name in ('report.docx','sample.hwp'):
        line(name).click();words.first.wait_for();p.wait_for_timeout(400)
        assert p.evaluate("r=>{const b=$('#pdfReader').getBoundingClientRect(),s=$('.pdfScroll');return b.left===0&&b.width>=r-20&&s.scrollWidth<=s.clientWidth}",width)
        assert p.evaluate("[...document.querySelectorAll('.pdfBar button, .pdfBar input')].every(e=>!e.offsetWidth||e.getBoundingClientRect().right<=$('#pdfReader').getBoundingClientRect().right)")
        shot(f'{name.split(".")[1]}-{width}')
        if name=='sample.hwp':reader.locator('.pdfNotes').click();assert not reader.is_visible() and p.locator('#pdfBack').inner_text()=='문서로';p.click('#pdfBack')
        close()
    p.set_viewport_size(dict(width=1440,height=900))

    # The archive, and a file of a shared post, which stays out of the journal.
    p.evaluate("goView('archive')");p.locator('#archive a.grow',has_text='report.docx').click();p.locator('#pdfReader:not(.cover).listed .docText').first.wait_for();shot('archive')
    reader.locator('.pdfMore').click();assert p.locator('.modal.menu [data-pdf]').all_inner_texts()==['다른 앱으로 열기','저장'];p.keyboard.press('Escape');close()
    p.route('**/api/peek',lambda r:r.fulfill(body=sample,content_type='application/octet-stream'))
    p.evaluate("""([sha,size])=>{app.demo=false;setTeam({me:'me',people:{me:{id:'me',nick:'나'}},edges:[],rooms:{r:{id:'r',name:'공간',mode:'group',owner:'me',people:['me'],posts:[
      {id:'p',date:selected,author:'me',created:new Date().toISOString(),files:[{id:'f',name:'shared.hwp',kind:'note',size,sha256:sha}]}]}}});
      view='spaces';spaceID='r';spaceTab='log';render()}""",[hashlib.sha256(sample).hexdigest(),len(sample)])
    p.locator('[data-shared-pdf]').click();p.locator('#pdfReader.cover .docText').first.wait_for();assert p.locator('.docNote button').inner_text()=='내 일지에 저장';shot('shared');close();assert workers(0)

    away=[u for u in requests if not u.startswith(home.rsplit('/',1)[0]) and not u.startswith(('blob:','data:'))]
    assert not away,away
    assert not any(u.endswith('/nudge') for u in requests)
    assert not errors,errors
  finally:app.terminate()
print('Word and Hangul documents: reader, quotes, hostile and broken files, narrow layouts OK')
