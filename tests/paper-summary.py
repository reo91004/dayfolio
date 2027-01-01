"""Paper citation rendering, passage jumps and temporary marks using synthetic pages."""
import ast,json,os,random,subprocess,tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

# Reuse the PDF fixture writer without running its UI tests.
source=ast.parse(Path(__file__).with_name('pdf.py').read_text())
exec(compile(ast.Module(body=[next(n for n in source.body if isinstance(n,ast.FunctionDef) and n.name=='pdf')],type_ignores=[]),'pdf fixture','exec'))
with tempfile.TemporaryDirectory() as tmp,sync_playwright() as api:
    tmp=Path(tmp)
    quote='The shaded garden measured 31.7 percent moisture.'
    pages=[[f'Page {n} of the garden observation.'] for n in range(1,24)]
    pages[17]=[quote,'The open garden measured 26.4 percent moisture.']
    doc=tmp/'garden.pdf';doc.write_bytes(pdf(pages))
    app=subprocess.Popen([os.environ['DAYFOLIO_BIN'],'--no-open'],env={**os.environ,'DAYFOLIO_HOME':str(tmp/'data')},stdout=subprocess.PIPE)
    try:
        browser=api.webkit.launch() if os.getenv('BROWSER_ENGINE')=='webkit' else api.chromium.launch(executable_path=os.environ.get('CHROMIUM'))
        p=browser.new_page(viewport={'width':1300,'height':900},locale='ko-KR');p.set_default_timeout(8000)
        errors=[];p.on('pageerror',lambda e:errors.append(str(e)))
        p.goto(app.stdout.readline().decode().strip());p.locator('#work .cm-content').wait_for()
        m={'role':'ai','text':'한글 🪴 결과(p. 18)','citations':[{'at':7,'page':18,'text':quote}]}
        assert len(m['text'].split('(p.')[0])==7
        output=p.evaluate('m=>aiMessage(m,1,23)',m)
        assert 'data-evidence' in output and '#evidence' not in output and '\ue000' not in output,output
        for code in ['`(p. 18)`','```\n(p. 18)\n```','$x=\\text{(p. 18)}$']:
            assert 'data-turn' not in p.evaluate("s=>aiMessage({role:'ai',text:s},1,23)",code)
        assert 'data-turn' not in p.evaluate("()=>aiMessage({role:'ai',text:'(p. 24)'},1,23)")
        partial=p.evaluate("()=>aiMessage({role:'ai',text:'result',coverage:{total:23,sent:[1,2],empty:[3],finished:true,complete:false}},1,23)")
        assert '부분 요약' in partial and '2/23' in partial and '처리 중' not in partial
        live=p.evaluate("()=>aiMessage({role:'ai',text:'결과【p. 18|The shaded'},undefined,23)")
        assert 'The shaded' not in live
        p.set_input_files('#files',str(doc));p.locator('#book .fileline a.grow',has_text=doc.name).click()
        p.locator('#pdfReader .page[data-page-number="1"] .textLayer span').first.wait_for()
        p.evaluate("m=>{showBeside('ask');reader.el.querySelector('.paperAsk').innerHTML=aiMessage(m,1,23)}",m)
        p.locator('[data-evidence]').click()
        mark=p.locator('.page[data-page-number="18"] .pdfMarks i.hot')
        mark.first.wait_for();assert p.locator('.pdfPage').input_value()=='18'
        assert p.evaluate('paperMarks().notes.length')==0
        p.locator('[data-evidence]').click();mark.first.wait_for(state='hidden',timeout=5000)
        assert p.evaluate('paperMarks().notes.length')==0
        p.locator('[data-evidence]').click();mark.first.wait_for()
        p.evaluate("()=>reader.el.querySelector('.paperAsk').insertAdjacentHTML('beforeend',aiMessage({role:'ai',text:'(p. 1)'},2,23))")
        p.locator('[data-turn="1"]').click();assert p.locator('.pdfPage').input_value()=='1'
        assert not mark.count()
        assert not errors,errors
        browser.close()
        print('PASS · Markdown citation, Unicode offset, math/code preserved, partial status, page jump, expiry, repeated click, page-only fallback, no stored annotation')
    finally:
        app.terminate();app.wait(timeout=8)
