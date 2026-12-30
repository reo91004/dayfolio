"""End to end test using two isolated desktops and an encrypted, local-only test hub."""
import os,subprocess,tempfile,json
from pathlib import Path
from playwright.sync_api import sync_playwright
with tempfile.TemporaryDirectory() as tmp,sync_playwright() as api:
    browser=api.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--no-zygote','--disable-dev-shm-usage'])
    errors=[]
    running=[]
    def desktop(name):
        process=subprocess.Popen([os.environ['DAYFOLIO_BIN'],'--no-open'],env={**os.environ,'DAYFOLIO_HOME':str(Path(tmp)/name)},stdout=subprocess.PIPE)
        running.append(process)
        p=browser.new_page(viewport=dict(width=1440,height=940),locale='ko-KR')
        p.on('pageerror',lambda e:errors.append(str(e)))
        p.on('console',lambda x:print('error',x.text) if x.type=='error' else None)
        p.set_default_timeout(16000)
        p.goto(process.stdout.readline().decode().strip())
        p.locator('#work').wait_for()
        return p
    def click(p,a,v=None,scope=''):
        p.locator(scope+'[data-a="'+a+'"]'+('' if v==None else '[data-v="'+v+'"]')).first.click()
        p.locator('.lock').wait_for(state='detached')
    def shot(p,name):
        if os.getenv('SHOTS'):p.screenshot(path=os.environ['SHOTS']+'/'+name+'.png',full_page=True)
    try:
        a=desktop('owner')
        b=desktop('peer')
        d=a.evaluate('selected')
        d2=a.evaluate('offset(selected,-1)')
        a.fill('#work .cm-content','비공개 일지 · personal note')
        click(a,'lecture')
        a.fill('#lectureTitle','선형대수 4강')
        a.fill('#lectureURL','https://example.org/class/4')
        a.fill('#lectureProgress','16:20까지')
        click(a,'saveLecture')
        a.set_input_files('#files',dict(name='노트.md',mimeType='text/plain',buffer=b'only share file'))
        a.locator('.lock').wait_for(state='detached')
        a.locator('.fileline').first.wait_for()
        click(a,'day',d2,'.cal ')
        click(a,'reuseBox')
        click(a,'reuseOne')
        assert a.locator('.fileline').count()==1
        assert len(list((Path(tmp)/'owner'/'objects').iterdir()))==1
        click(a,'today')
        click(a,'daymenu')
        click(a,'week')
        assert '선형대수 4강' in a.locator('#reportText').evaluate('e=>e.value')
        click(a,'view','home','#side ')
        a.evaluate("goDate(offset(selected,1))")
        click(a,'resume')
        click(a,'resumeItem')
        assert a.input_value('#lectureProgress')=='16:20까지'
        a.fill('#lectureProgress','완강')
        click(a,'saveLecture')
        click(a,'today')
        shot(a,'journal')
        personal_view=a.locator('.cal .cell').evaluate_all('(els)=>els.map(e=>e.dataset.v)')
        bounds=a.locator('.cal').bounding_box()
        click(a,'view','spaces')
        shot(a,'setup')
        click(a,'hostBox')
        a.select_option('#hostIP','127.0.0.1')
        a.fill('#hostNick','Researcher')
        click(a,'startHub')
        click(a,'studySpace')
        a.fill('#roomTitle','선형대수 스터디')
        a.fill('#roomGoal','매주 목요일 · 진도와 질문을 공유합니다.')
        click(a,'createSpace')
        assert a.locator('.spaceTitle').inner_text()=='선형대수 스터디'
        assert a.locator('.cal .cell').evaluate_all('(els)=>els.map(e=>e.dataset.v)')==personal_view
        assert a.locator('.cal').bounding_box()==bounds
        assert 'personal note' not in a.locator('#main').inner_text()
        assert '선형대수 4강' not in a.locator('#main').inner_text()
        assert not a.locator('#miniGrass [data-a=day]').count()
        click(a,'members')
        click(a,'inviteRoom')
        code=a.input_value('#joinCode')
        click(a,'close')
        click(b,'view','spaces')
        click(b,'joinBox')
        b.fill('#inviteCode',code)
        b.fill('#memberNick','Jin')
        click(b,'joinHub')
        assert '선형대수 스터디' in b.locator('.spaceTitle').inner_text()
        click(b,'spaceTab','friends')
        click(b,'friend')
        click(a,'refreshSpace')
        click(a,'spaceTab','friends')
        click(a,'friend')
        click(a,'chooseDays')
        a.check('[data-shareday="'+d+'"]')
        click(a,'saveDays')
        click(b,'refreshSpace')
        assert b.locator('.weeks .filled').count()==1
        shot(b,'friends')
        click(a,'view','home','#side ')
        click(a,'shareDay')
        click(a,'composeFor')
        assert not a.locator('#postText').evaluate('e=>e.value')
        a.fill('#postText .cm-content','기저와 차원 부분을 읽고 벡터 공간 예제를 정리했습니다.')
        a.fill('#postAsk','두 기저 사이의 변환을 다음 시간에 같이 볼까요?')
        a.fill('#postNext','연습문제 3번 풀이 정리')
        a.check('[data-sharefile]')
        a.check('[data-lecture]')
        click(a,'savePost')
        click(b,'spaceTab','log')
        click(b,'compose')
        b.fill('#postText .cm-content','직교 사영 예제를 풀었습니다. 다음 모임에서 풀이를 공유하겠습니다.')
        click(b,'savePost')
        assert b.locator('.post').count()==2
        assert 'personal note' not in b.locator('#main').inner_text()
        assert 'personal note' not in (Path(tmp)/'owner/hub/hub.json').read_text()
        click(b,'takeFile')
        click(b,'roomDownload')
        click(b,'saveSharedLecture')
        click(b,'copyLecture')
        shared=json.loads((Path(tmp)/'peer/journal.json').read_text())['entries'][d]
        assert len(shared['lectures'])==len(shared['files'])==1
        assert (Path(tmp)/'peer/objects'/shared['files'][0]['sha256']).read_bytes()==b'only share file'
        click(a,'refreshSpace')
        shot(a,'team')
        click(a,'editPost')
        a.fill('#postNext','수정 후 연습문제 3번 풀이')
        click(a,'savePost')
        assert a.locator('.post').count()==2 and '수정 후' in a.locator('#main').inner_text()
        a.check('#onlyFiles')
        assert a.locator('.post').count()==1
        click(a,'serverSettings')
        a.locator('[data-a="passwordBox"]').wait_for()  # syncing needs a password on any server
        click(a,'close')
        click(a,'spaceTab','admin')
        click(a,'stopHub');click(a,'stopNow')
        click(a,'startHub')
        click(a,'spaceTab','log')
        click(b,'refreshSpace')
        assert '수정 후' in b.locator('#main').inner_text()
        # Selected days, drafts and search results stay in the correct workspace.
        click(b,'roomDay',d2,'.cal ')
        assert b.locator('.post').count()==0
        b.fill('#roomDraft .cm-content','이전 날짜의 벡터 공간 기록')
        assert '이전 날짜의 벡터 공간 기록' not in (Path(tmp)/'owner/hub/hub.json').read_text()
        click(b,'roomDay',d,'.cal ')
        assert not b.locator('#roomDraft').evaluate('e=>e.value') and b.locator('.post').count()==2
        click(b,'roomDay',d2,'.cal ')
        assert b.locator('#roomDraft').evaluate('e=>e.value')=='이전 날짜의 벡터 공간 기록'
        click(b,'compose')
        assert b.input_value('#postDate')==d2 and b.locator('#postText').evaluate('e=>e.value')=='이전 날짜의 벡터 공간 기록'
        click(b,'savePost')
        assert b.locator('.post').count()==1 and not b.locator('#roomDraft').evaluate('e=>e.value')
        click(b,'roomMode','list')
        assert b.locator('.sharedList .entryLine').first.is_visible() and not b.locator('.cal').is_visible()
        click(b,'roomMode','month')
        click(b,'roomMonth','1')
        assert b.evaluate('view')=='spaces' and b.evaluate('selected')==d
        click(b,'roomToday')
        assert b.locator('.post').count()==2
        click(b,'roomSearch')
        b.fill('#roomQuery','personal note')
        assert b.locator('#roomResults [data-a=roomResult]').count()==0
        b.fill('#roomQuery','이전 날짜의 벡터')
        click(b,'roomResult',d2)
        assert b.locator('.post').count()==1
        assert b.locator('.cal .chosen').get_attribute('data-v')==d2
        click(b,'roomActivity')
        assert b.locator('.modal .weeks').count()==2
        click(b,'close')
        first=b.evaluate('spaceID')
        click(b,'newSpace')
        b.fill('#roomTitle','두 번째 프로젝트')
        click(b,'createSpace')
        assert b.locator('.post').count()==0 and b.locator('.cal .snip').count()==0
        click(b,'openSpace',first)
        assert b.locator('.cal .chosen').get_attribute('data-v')==d2
        assert b.locator('.post').count()==1
        click(b,'roomToday')
        click(a,'members');click(a,'askKick');click(a,'memberKick')
        click(b,'refreshSpace')
        assert '수정 후' not in b.locator('#main').inner_text()
        assert not errors,errors
        print('Shared calendar parity, per-room dates, drafts, search, two desktop clients, storage reuse, lecture progress, friendship, shares, edits, restart, access removal OK')
    except:
        for name,p in zip(['owner','peer'],[a,b]):
            print(p.locator('body').inner_text()[-650:])
            shot(p,'err_'+name)
        print(errors)
        raise
    finally:
        browser.close()
        for proc in running:
            proc.terminate()
            proc.wait()
