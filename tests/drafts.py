"""Selected research notes reach a draft, and only approval appends to a disposable journal."""
import json, os, subprocess, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

with tempfile.TemporaryDirectory(prefix='dayfolio-drafts-') as tmp, sync_playwright() as pw:
    env={**os.environ,'DAYFOLIO_HOME':str(Path(tmp)/'data')}
    process=subprocess.Popen([os.environ['DAYFOLIO_BIN'],'--no-open'],env=env,stdout=subprocess.PIPE)
    try:
        base=process.stdout.readline().decode().strip()
        browser=pw.webkit.launch() if os.getenv('BROWSER_ENGINE')=='webkit' else pw.chromium.launch(executable_path=os.getenv('CHROMIUM'))
        p=browser.new_page(viewport={'width':1280,'height':820},locale='ko-KR')
        p.set_default_timeout(7000)
        errors=[];p.on('pageerror',lambda e:errors.append(str(e)))
        p.goto(base);p.locator('#work .cm-content').wait_for()
        p.evaluate("async()=>{await api('privacy',{write:false});app.localOnly=false;const b=normalize(entry(selected));state=(await api('save',{date:selected,base:b,entry:{...b,work:'원래 한 일',learn:'나의 해석',projects:['study']}})).state;draft=normalize(entry(selected));drawBook();}")
        calls=[]; pending=[]; hold={'page':False}; failures={'create':False}
        def route(r):
            data=r.request.post_data_json;calls.append(data)
            op=data['op']
            if op=='page' and hold['page']:
                pending.append(r);return
            if op=='create' and failures['create']:
                r.fulfill(status=400,json={'error':'선택한 자료 보존 확인'});return
            if op=='info':out={'tools':{'codex':True},'notes':{'study':'https://www.notion.so/'+'2'*32}}
            elif op=='notes':out={'settings':p.evaluate('prefs'),'pages':[{'title':'관측 기록','url':'https://www.notion.so/'+'3'*32,'text':'관측 9/180건, 결과 미확인'}]}
            elif op=='page':out={'material':{'title':'관측 기록','url':'https://www.notion.so/'+'3'*32,'text':'처리 9/180건\n개인적으로 제외할 내용','truncated':True}}
            elif op=='folder':out={'material':{'title':'폴더 · 커밋','folder':'folder-a','path':'','text':'abcdef 수정 사항'}}
            elif op=='create':
                assert data['date']==p.evaluate('selected') and data['where']=='codex'
                assert len(data['sources'])==1 and data['sources'][0]['text']=='처리 9/180건'
                out={'draft':{'id':'draft-test-id','date':data['date'],'projectID':'study','source':'오늘 한 일 · Codex','text':'- 관측 9/180건을 마쳤다.\n\n[관측 기록](https://www.notion.so/'+'3'*32+')'},'items':[]}
            else:raise AssertionError(data)
            r.fulfill(json=out)
        p.route('**/api/daily-draft?*',route)
        p.locator('[data-a=dailyDraft]').click()
        p.locator('#ddFind').click()
        p.locator('[data-dd-page="0"]').click()
        source=p.locator('[data-dd-text="0"]');source.fill('처리 9/180건')
        if os.getenv('DAYFOLIO_SHOTS'):
            shots=Path(os.environ['DAYFOLIO_SHOTS']);shots.mkdir(parents=True,exist_ok=True);p.screenshot(path=str(shots/'draft-materials.png'))
        p.locator('.modal [data-a=close]').last.click()
        p.locator('[data-a=dailyDraft]').click();assert source.input_value()=='처리 9/180건'
        failures['create']=True;p.locator('#ddMake').click();p.locator('#ddStatus',has_text='선택한 자료 보존 확인').wait_for()
        assert source.input_value()=='처리 9/180건';failures['create']=False
        p.locator('#ddMake').click()
        p.locator('#addText').wait_for();assert '9/180' in p.locator('#addText').input_value()
        assert p.locator('#addLearn').input_value()=='' and p.locator('#destProject').input_value()=='study'
        p.locator('.modal [data-a=close]').last.click()
        assert p.evaluate('draft.work')=='원래 한 일' and p.evaluate('draft.learn')=='나의 해석'
        p.locator('[data-a=dailyDraft]').click();p.locator('#ddMake').click();p.locator('#addText').wait_for()
        p.locator('[data-a=accept]').click();p.locator('.modal').wait_for(state='detached')
        assert '원래 한 일' in p.evaluate('draft.work') and '9/180' in p.evaluate('draft.work')
        assert 'https://www.notion.so/'+'3'*32 in p.evaluate('draft.work') and p.evaluate('draft.learn')=='나의 해석'
        p.locator('#work .notionRefs').click();p.locator('#overlay .refRow').first.wait_for()
        assert p.locator('#overlay .refRow').count()==1
        p.locator('#overlay .refRow').click();p.locator('#overlay .modal').wait_for(state='detached')
        p.locator('[data-a=dailyDraft]').click();p.locator('#ddMake').click();p.locator('#addText').wait_for()
        p.locator('[data-a=accept]').click();p.locator('.toast.err').last.wait_for()
        assert p.evaluate('draft.work').count('9/180')==1
        p.locator('.modal [data-a=close]').last.click()
        p.evaluate("()=>{preview({source:'Notion',text:'원문 일부',url:'https://www.notion.so/'+'4'.repeat(32),truncated:true})}")
        assert '[Notion 원문' in p.locator('#addText').input_value()
        p.locator('.modal [data-a=close]').last.click()
        p.evaluate("()=>{app.links.notion={method:'oauth',name:'연구실',page:'https://www.notion.so/'+'1'.repeat(32),pageTitle:'원래 동기화 위치'};prefs.notion=app.links.notion.page;notionBox(false);$('#npResults').innerHTML=info('file-text','참고용 페이지','설명','notionChoose','https://www.notion.so/'+'5'.repeat(32));}")
        p.locator('[data-a=notionChoose]').click()
        assert p.locator('#npDialog').input_value().endswith('5'*32)
        assert p.evaluate('prefs.notion').endswith('1'*32)
        p.locator('.modal [data-a=close]').last.click()
        p.locator('[data-a=dailyDraft]').click()
        for width in (301,375,720,1280):
            p.set_viewport_size({'width':width,'height':820})
            assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'),width
        p.set_viewport_size({'width':1280,'height':820})
        hold['page']=True;p.locator('summary',has_text='Notion 연구 기록').click();p.locator('#ddRead').click()
        for _ in range(100):
            if pending:break
            p.wait_for_timeout(20)
        assert pending
        p.locator('.modal [data-a=close]').last.click()
        pending[0].fulfill(json={'material':{'title':'추가 자료','url':'https://www.notion.so/'+'6'*32,'text':'닫은 뒤 자료'}})
        p.evaluate('async()=>{while(dailyDraft.running)await new Promise(resolve=>setTimeout(resolve,10))}')
        p.locator('[data-a=dailyDraft]').click()
        p.locator('#ddSources').wait_for()
        assert p.locator('[data-dd-text]').count()==2, (p.evaluate('dailyDraft'), errors, p.locator('#ddStatus').all_text_contents())
        p.locator('.modal [data-a=close]').last.click()
        p.evaluate("()=>{filter='study';preview({source:'직접 선택',text:'공통 기록',projectID:''})}")
        assert p.locator('#destProject').input_value()==''
        p.locator('.modal [data-a=close]').last.click()
        p.evaluate("async()=>{filter='';await api('privacy',{write:true});app.localOnly=true}")
        n=len(calls);p.locator('[data-a=dailyDraft]').click()
        p.locator('.modal',has_text='외부 연동이 잠겨 있습니다').wait_for();assert len(calls)==n
        assert not errors,errors
        print('PASS · source selection/edit, close/reopen, cancel, append with source, private insights unchanged, duplicate approval blocked, Notion import source, temporary Notion selection, modal close during fetch, narrow layout, lock')
        browser.close()
    finally:
        process.terminate();process.wait(timeout=8)
