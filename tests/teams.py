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
        click(a,'addsection')
        click(a,'lecture')
        a.fill('#lectureTitle','선형대수 4강')
        a.fill('#lectureURL','https://example.org/class/4')
        a.fill('#lectureProgress','16:20까지')
        click(a,'saveLecture')
        a.set_input_files('#files',dict(name='노트.md',mimeType='text/plain',buffer=b'only share file'))
        a.locator('.lock').wait_for(state='detached')
        a.locator('.fileline').first.wait_for()
        click(a,'day',d2,'.cal ')
        # Offered whatever project is chosen, and only while there is something to take.
        a.evaluate("()=>{filter='other';drawBook()}");assert a.locator('[data-a=reuseBox]').count()==1
        a.evaluate("()=>{filter='';drawBook()}")
        a.locator('.dayFiles summary').click() # and it stays unfolded from here on
        click(a,'reuseBox')
        click(a,'reuseOne')
        assert a.locator('.fileline').count()==1 and a.locator('[data-a=reuseBox]').count()==0
        assert len(list((Path(tmp)/'owner'/'objects').iterdir()))==1
        click(a,'today')
        click(a,'daymenu')
        click(a,'week')
        assert '선형대수 4강' in a.locator('#reportText').evaluate('e=>e.value')
        click(a,'view','home','#side ')
        a.evaluate("goDate(offset(selected,1))")
        click(a,'addsection')
        click(a,'resume')
        click(a,'resumeItem')
        assert a.input_value('#lectureProgress')=='16:20까지'
        a.fill('#lectureProgress','완강')
        click(a,'saveLecture')
        click(a,'today')
        shot(a,'journal')
        personal_view=a.locator('.cal .cell').evaluate_all('(els)=>els.map(e=>e.dataset.v)')
        a.evaluate('Promise.all(document.getAnimations().map((x)=>x.finished))') # on the last day of a month the calendar has just moved
        bounds=a.locator('.cal').bounding_box()
        assert a.locator('.periodGoals').is_visible() and not a.locator('#miniGrass').count()
        click(a,'view','spaces')
        shot(a,'setup')
        click(a,'hostBox')
        a.locator('[value="127.0.0.1"]').check()
        a.fill('#hostNick','Researcher')
        click(a,'startHub')
        click(a,'studySpace')
        a.fill('#roomTitle','선형대수 스터디')
        a.fill('#roomGoal','매주 목요일 · 진도와 질문을 공유합니다.')
        click(a,'createSpace')
        assert a.locator('.spaceTitle').inner_text()=='선형대수 스터디'
        assert a.locator('.cal .cell').evaluate_all('(els)=>els.map(e=>e.dataset.v)')==personal_view
        # The private checklist takes space above its calendar, never in a shared room.
        shared=a.locator('.cal').bounding_box()
        assert shared['x']==bounds['x'] and shared['y']<bounds['y']
        assert a.evaluate("()=>{const c=$('.cal'),b=$('.board');return c.offsetWidth===b.clientWidth && c.scrollHeight<=c.clientHeight+1}")
        assert not a.locator('.periodGoals, .meetingLine, .recentWork').count()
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
        # Sharing from the journal is one dialog, and nothing private stands in it on its own.
        click(a,'shareDay')
        assert not a.locator('#postText').evaluate('e=>e.value')
        assert a.locator('#shareRoom option').count()==1
        a.fill('#postText .cm-content','기저와 차원 부분을 읽고 벡터 공간 예제를 정리했습니다.')
        a.check('[data-sharefile]')
        a.check('[data-lecture]')
        # Of two notes on one lecture only the chosen one goes out.
        assert a.evaluate("(l=>shareChoices(selected,{...blankDraft(),lectures:[{...l,progress:'다른 메모'}]}).includes('checked'))(entry(selected).lectures[0])")==False
        click(a,'savePost','share')
        assert a.locator('.post').count()==1 and not a.locator('.modal').count()
        click(b,'spaceTab','log')
        b.fill('#roomDraft .cm-content','직교 사영 예제를 풀었습니다. 다음 모임에서 풀이를 공유하겠습니다.')
        b.press('#roomDraft .cm-content','ControlOrMeta+Enter')
        b.locator('.post').nth(1).wait_for()
        assert not b.locator('#roomDraft').evaluate('e=>e.value')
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
        a.fill('#editDraft .cm-content','수정 후 연습문제 3번 풀이')
        click(a,'savePost',scope='.post.editing ')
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
        b.locator('[data-compose=attach]').click()
        b.locator('[data-compose=device]').wait_for()
        with b.expect_file_chooser() as chosen:
            b.locator('[data-compose=device]').click()
        chosen.value.set_files(dict(name='메모.txt',mimeType='text/plain',buffer=b'from this computer'))
        assert b.locator('.chip').count()==1
        click(b,'savePost','new')
        assert b.locator('.post').count()==1 and not b.locator('#roomDraft').evaluate('e=>e.value') and not b.locator('.chip').count()
        assert '메모.txt' in b.locator('.post').inner_text()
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
        # Threads: one person types while the other one's reply arrives.
        click(b,'openSpace',first)
        click(b,'roomDay',d,'.cal ')
        click(a,'spaceTab','log')
        a.uncheck('#onlyFiles')
        click(a,'refreshSpace')
        root=a.locator('.post[data-open]').filter(has_text='수정 후').get_attribute('data-open')
        replies=lambda p:p.locator('.post.reply')
        def send(p,text):
            n=replies(p).count()
            p.fill('#replyDraft .cm-content',text)
            click(p,'savePost','r:'+root)
            replies(p).nth(n).wait_for()
        a.set_viewport_size(dict(width=1440,height=900))
        a.locator('.post[data-open="%s"] .postText'%root).click()
        a.locator('#replyDraft').wait_for()
        assert not a.locator('.cal').count() and not replies(a).count()
        a.keyboard.press('Escape')
        a.locator('.cal').wait_for()
        click(a,'openThread',root)
        click(b,'refreshSpace')
        click(b,'openThread',root)
        for n in range(8):send(b,f'{n+1}번째 댓글입니다.\n- 풀이를 조금 더 적어 둡니다.')
        replies(a).nth(7).wait_for(timeout=30000)
        a.fill('#replyDraft .cm-content','쓰고 있는 댓글')
        a.evaluate('scrollTo(0,60)')
        place=a.evaluate('scrollY')
        send(b,'치는 동안 도착한 댓글')
        replies(a).nth(8).wait_for(timeout=30000)
        assert a.locator('#replyDraft').evaluate('e=>e.value')=='쓰고 있는 댓글'
        assert a.evaluate('scrollY')==place and a.evaluate("document.activeElement.closest('#replyDraft')!==null")
        shot(a,'thread-1440')
        click(a,'savePost','r:'+root)
        replies(a).nth(9).wait_for()
        assert not a.locator('#replyDraft').evaluate('e=>e.value')
        # A drawing becomes a picture in the thread.
        def draw(p,color,y):
            p.locator('.drawModal canvas').nth(1).wait_for()
            p.click(f'.drawTool[data-tool="color:{color}"]')
            box=p.locator('.drawPaper').bounding_box()
            p.mouse.move(box['x']+box['width']*.2,box['y']+box['height']*y)
            p.mouse.down()
            for k in range(1,12):p.mouse.move(box['x']+box['width']*(.2+k*.05),box['y']+box['height']*(y+(k%3)*.03))
            p.mouse.up()
        colors="""async (img)=>{await img.decode();const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;const g=c.getContext('2d');g.drawImage(img,0,0);const d=g.getImageData(0,0,c.width,c.height).data;let red=0,blue=0;for(let i=0;i<d.length;i+=4){if(d[i]>180&&d[i+2]<110&&d[i+1]<110)red++;if(d[i+2]>180&&d[i]<90)blue++;}return [red,blue]}"""
        a.locator(f'.composeBar [data-draw="r:{root}"]').click()
        draw(a,'#d64541',.4)
        a.click('[data-tool=undo]');a.click('[data-tool=redo]')
        a.keyboard.press('Escape');a.locator('.drawAsk').wait_for()
        a.mouse.click(20,400);assert a.locator('.drawAsk').count()==1  # beside the question
        a.click('[data-ask=stay]')
        a.screenshot(path=os.environ['SHOTS']+'/board-1440.png') if os.getenv('SHOTS') else None
        a.click('.drawDone')
        a.locator('.chip img').wait_for()
        click(a,'savePost','r:'+root)
        a.locator('.post.reply img[src^="blob:"]').wait_for()
        red,blue=a.locator('.post.reply .shot img').evaluate(colors)
        assert red>100 and not blue,(red,blue)
        # 이어 그리기 starts from that picture.
        b.locator('.post.reply img[src^="blob:"]').wait_for(timeout=30000)
        b.locator('.post.reply [data-draw^="on:"]').click()
        draw(b,'#2f6fd6',.7)
        b.click('.drawDone')
        b.locator('.chip img').wait_for()
        click(b,'savePost','r:'+root)
        b.locator('.post.reply .shot img[src^="blob:"]').nth(1).wait_for()
        red,blue=b.locator('.post.reply .shot img').nth(1).evaluate(colors)
        assert red>100 and blue>100,(red,blue)
        b.locator('.shotView').first.click()
        b.locator('.bigImage').wait_for()
        click(b,'close')
        if os.getenv('SHOTS'):
            a.locator('.post.reply .shot img[src^="blob:"]').nth(1).wait_for(timeout=30000)
            a.evaluate('scrollTo(0,document.documentElement.scrollHeight)');a.wait_for_timeout(300)
            a.screenshot(path=os.environ['SHOTS']+'/thread-end-1440.png')
            a.set_viewport_size(dict(width=720,height=900));a.wait_for_timeout(500)
            a.screenshot(path=os.environ['SHOTS']+'/thread-720.png')
            a.locator(f'.composeBar [data-draw="r:{root}"]').click();draw(a,'#178a5b',.5)
            a.screenshot(path=os.environ['SHOTS']+'/board-720.png')
            a.click('[data-tool=clear]');a.keyboard.press('Escape');a.click('[data-ask=drop]')
        # A server without threads offers no reply.
        a.evaluate('team.threads=undefined;spacesView()')
        assert not a.locator('#replyDraft').count() and '업데이트' in a.locator('.threadFoot').inner_text()
        a.evaluate('team.threads=true;spacesView()')
        # Edit a reply, and count it nowhere as a post.
        click(a,'editPost',scope='.post.reply ')
        a.fill('#editDraft .cm-content','고친 댓글')
        # Another device was faster: the first press says so, the second one saves.
        a.evaluate("roomDrafts.get([...roomDrafts.keys()].find((k)=>k.includes('/e:'))).revision='2001'")
        click(a,'savePost',scope='.post.editing ')
        assert a.locator('.toast',has_text='먼저 고친 글').count() and a.locator('.post.editing').count()==1
        click(a,'savePost',scope='.post.editing ')
        a.locator('.post.editing').wait_for(state='detached')
        assert '고친 댓글' in a.locator('#threadPosts').inner_text()
        a.locator('[data-thread=close]').click()
        assert a.locator('.post').count()==2 and '댓글 12개' in a.locator('.post[data-open="%s"]'%root).inner_text()
        assert a.locator('.cal .chosen .roomCount').inner_text()=='2건'
        for width in (1440,720):
            a.set_viewport_size(dict(width=width,height=900))
            a.fill('#roomDraft .cm-content','오늘 정리한 내용입니다.')
            a.wait_for_timeout(400)
            a.screenshot(path=os.environ['SHOTS']+f'/composer-{width}.png') if os.getenv('SHOTS') else None
        a.fill('#roomDraft .cm-content','')
        click(a,'roomSearch')
        a.fill('#roomQuery','고친 댓글')
        click(a,'openThread',root,'#roomResults ')
        a.locator('#threadPosts').wait_for()
        # Removing the post removes its replies, also under the other person's feet.
        b.fill('#replyDraft .cm-content','지워지기 전에 쓰던 댓글')
        click(a,'askRemovePost',root);click(a,'removePost')
        b.locator('#roomDraft').wait_for(timeout=30000)
        assert b.locator('#roomDraft').evaluate('e=>e.value')=='지워지기 전에 쓰던 댓글'
        hub=json.loads((Path(tmp)/'owner/hub/hub.json').read_text())
        assert not [x for r in hub['Rooms'].values() for x in r['posts'] if x.get('parent')]
        b.fill('#roomDraft .cm-content','')
        # A drawing in the personal journal is an ordinary attachment.
        a.set_viewport_size(dict(width=1440,height=900))
        click(a,'view','home','#side ')
        n=a.locator('.fileline').count()
        a.locator('[data-draw=journal]').click()
        draw(a,'#2f6fd6',.5)
        a.click('.drawDone')
        a.locator('.fileline').nth(n).wait_for()
        assert a.locator('#main').get_by_text('그림-').count()
        click(a,'view','spaces')
        a.set_viewport_size(dict(width=1440,height=940))
        click(a,'members');click(a,'askKick');click(a,'memberKick')
        click(b,'refreshSpace')
        assert not b.locator('.roomNav[data-v="%s"]'%first).count()
        assert not errors,errors
        print('Shared calendar parity, per-room dates, drafts, search, two desktop clients, storage reuse, lecture progress, friendship, shares, edits, threads, pictures, drawing, restart, access removal OK')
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
