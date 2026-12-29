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
        p=browser.new_page(viewport=dict(width=1440,height=940),timezone_id='Asia/Seoul',locale='ko-KR')
        p.on('pageerror',lambda e:errors.append(str(e)))
        p.on('console',lambda x:print('error',x.text) if x.type=='error' else None)
        p.set_default_timeout(6000)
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
        a.fill('#work','비공개 일지 · personal note')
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
        assert '선형대수 4강' in a.input_value('#reportText')
        click(a,'view','home','#side ')
        a.evaluate("goDate(offset(selected,1))")
        click(a,'resume')
        click(a,'resumeItem')
        assert a.input_value('#lectureProgress')=='16:20까지'
        a.fill('#lectureProgress','완강')
        click(a,'saveLecture')
        click(a,'today')
        shot(a,'journal')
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
        click(a,'members')
        click(a,'inviteRoom')
        code=a.input_value('#joinCode')
        click(a,'close')
        click(b,'view','spaces')
        click(b,'joinBox')
        b.fill('#inviteCode',code)
        b.fill('#memberNick','Jin')
        click(b,'joinHub')
        assert '선형대수 스터디' in b.locator('#main').inner_text()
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
        assert not a.input_value('#postText')
        a.fill('#postText','기저와 차원 부분을 읽고 벡터 공간 예제를 정리했습니다.')
        a.fill('#postAsk','두 기저 사이의 변환을 다음 시간에 같이 볼까요?')
        a.fill('#postNext','연습문제 3번 풀이 정리')
        a.check('[data-sharefile]')
        a.check('[data-lecture]')
        click(a,'savePost')
        click(b,'spaceTab','log')
        click(b,'compose')
        b.fill('#postText','직교 사영 예제를 풀었습니다. 다음 모임에서 풀이를 공유하겠습니다.')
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
        click(a,'stopHub');click(a,'stopNow')
        click(a,'startHub')
        click(b,'refreshSpace')
        assert '수정 후' in b.locator('#main').inner_text()
        click(a,'members');click(a,'askKick');click(a,'memberKick')
        click(b,'refreshSpace')
        assert '수정 후' not in b.locator('#main').inner_text()
        assert not errors,errors
        print('Two desktop clients, storage reuse, lecture progress, friendship, shares, edits, restart, access removal OK')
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
