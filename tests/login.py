"""Sign up with an access code and the administrator's approval, sign in on a second computer, share a journal between computers, recover a password and give
roles through a server with an outside address. Needs Go."""
import json, os, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parent.parent
text = b"BT /F1 14 Tf 60 760 Td (We align the traces.) Tj ET"
paper = b"""%%PDF-1.7
1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj
2 0 obj <</Type /Pages /Count 1 /Kids [3 0 R]>> endobj
3 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources <</Font <</F1 4 0 R>>>> /Contents 5 0 R>> endobj
4 0 obj <</Type /Font /Subtype /Type1 /BaseFont /Helvetica>> endobj
5 0 obj <</Length %d>> stream
%s
endstream endobj
trailer <</Root 1 0 R>>
%%%%EOF""" % (len(text), text)
# A stand-in for Claude Code, which waits when it is asked to.
claude = """#!%s
import json, os, sys, time
asked = sys.stdin.read().splitlines()[-1]
out = lambda v: print(json.dumps(v), flush=True)
out({"type": "system", "subtype": "init", "session_id": "one"})
while "기다려" in asked and not os.path.exists(os.path.dirname(os.path.abspath(sys.argv[0])) + "/go"):
    time.sleep(0.05)
out({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "답: " + asked}}})
out({"type": "result", "subtype": "success", "is_error": False, "result": ""})
""" % sys.executable
with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    tmp = Path(tmp)
    exe = tmp / ("Dayfolio.exe" if os.name == "nt" else "Dayfolio")
    subprocess.run(["go", "build", "-buildvcs=false", "-tags", "uitest", "-o", exe, "./app"], cwd=root, check=True)
    running, errors = [], []
    (tmp / "bin").mkdir()
    (tmp / "bin/claude").write_text(claude, "utf-8")
    (tmp / "bin/claude").chmod(0o700)
    if os.getenv("BROWSER_ENGINE") == "webkit":
        browser = pw.webkit.launch()
    else:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM"))

    def start(name, *args):
        p = subprocess.Popen([exe, *args], env={**os.environ, "DAYFOLIO_HOME": str(tmp / name), "PATH": str(tmp / "bin") + os.pathsep + os.environ["PATH"]}, stdout=subprocess.PIPE)
        running.append(p)
        return p.stdout.readline().decode().strip()

    def admin(*args):
        return subprocess.check_output([exe, *args], env={**os.environ, "DAYFOLIO_HOME": str(tmp / "server")}).decode()

    def desktop(name):
        page = browser.new_page(viewport={"width": 1280, "height": 800}, locale="ko-KR")
        page.set_default_timeout(8000)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(start(name, "--no-open"))
        page.locator("#work").wait_for()
        click(page, "view", "spaces")
        return page

    def click(page, a, v=None):
        # The settings have the sidebar to themselves, with one button that leads into them and one back.
        if a == "view" and (v == "backup") != bool(page.locator(".settings").count()):
            page.locator("[data-a=" + ("settings" if v == "backup" else "leaveSettings") + "]").click()
        page.locator(f'[data-a="{a}"]' + (f'[data-v="{v}"]' if v else "")).first.click()
        page.locator(".lock").wait_for(state="detached")

    def shot(page, name):
        if os.getenv("SHOTS"):
            page.wait_for_timeout(200)
            page.screenshot(path=os.environ["SHOTS"] + "/" + name + ".png")

    def enter_code(page, code, button="joinHub"):
        page.fill("#inviteCode", code)
        click(page, button)

    def member(page, nick, action):
        page.locator("#members .line", has_text=nick).locator('[data-a="memberMenu"]').click()
        click(page, action)

    try:
        start("server", "hub", "127.0.0.1", "admin")
        admin("relay", "study.example.org:443")

        # The administrator's own computer: names the server, takes requests and copies the access code.
        c = desktop("c")
        click(c, "joinBox")
        enter_code(c, admin("pair").splitlines()[-1])
        click(c, "spaceTab", "admin")
        click(c, "signups")
        click(c, "renameBox")
        c.fill("#serverName", "우리 가족")
        click(c, "rename")
        click(c, "accessCode")
        access = c.input_value("#joinCode")
        assert access.startswith("DF2-")
        shot(c, "access")
        click(c, "close")
        shot(c, "admin")

        # A fresh app knows no server. The access code leads to signing in and asking to join.
        a = desktop("a")
        a.locator('[data-a="joinBox"]').wait_for()
        assert a.locator("#loginName").count() == 0
        click(a, "joinBox")
        enter_code(a, access)
        a.get_by_role("heading", name="우리 가족").wait_for()
        click(a, "otherServer")
        a.get_by_role("heading", name="이 컴퓨터를 서버로 쓰기").wait_for()
        click(a, "view", "home")
        click(a, "view", "spaces")

        # A newcomer asks to join the published server without any code, and waits.
        click(a, "view", "home")
        click(a, "view", "spaces")
        shot(a, "login")
        a.fill("#loginName", "지수")
        click(a, "signupBox")
        shot(a, "signup")
        click(a, "signup")
        a.get_by_text("비밀번호를 입력하세요").wait_for()
        a.fill("#signPass", "correct horse")
        a.fill("#signPassAgain", "correct house")
        click(a, "signup")
        a.get_by_text("비밀번호 확인이 다릅니다").wait_for()
        assert "지수" not in (tmp / "server/hub/hub.json").read_text()
        a.fill("#signPassAgain", "correct horse")
        a.press("#signPassAgain", "Enter")
        a.get_by_role("heading", name="가입을 신청했습니다").wait_for()
        shot(a, "waiting")
        click(a, "refreshSpace")
        a.get_by_role("heading", name="가입을 신청했습니다").wait_for()

        # Signing up from the sync settings waits the same way, and nothing starts before the approval.
        f = desktop("f")
        click(f, "view", "backup")
        click(f, "syncOn")
        enter_code(f, access, "syncCode")
        f.fill("#syncName", "연우")
        click(f, "syncSignup")
        f.fill("#signPass", "long enough")
        f.fill("#signPassAgain", "long enough")
        click(f, "syncEnter", "signup")
        f.get_by_role("heading", name="가입을 신청했습니다").wait_for()
        shot(f, "sync-waiting")
        click(f, "close")
        click(f, "syncOn")
        click(f, "syncJoin")
        f.get_by_text("관리자가 가입을 승인하면").wait_for()
        click(f, "close")
        assert f.evaluate("!app.sync.on")
        assert not (tmp / "server/hub/journals").exists()

        # The administrator sees both requests, approves one and refuses the other.
        click(c, "refreshSpace")
        assert c.locator("#side .badge", has_text="2").is_visible()
        shot(c, "requests")
        c.locator("#requests .line", has_text="지수").get_by_role("button", name="승인").click()
        c.locator("#requests .groupHead", has_text="1건").wait_for()
        c.locator("#requests .line", has_text="연우").get_by_role("button", name="거절").click()
        shot(c, "refuse")
        click(c, "refuse")
        c.locator("#requests .groupHead", has_text="0건").wait_for()
        assert "연우" not in (tmp / "server/hub/hub.json").read_text()

        # Coming back to the window is enough to learn of the approval.
        a.evaluate("dispatchEvent(new Event('focus'))")
        a.locator('[data-a="newSpace"]').first.wait_for()
        click(a, "newSpace")
        a.fill("#roomTitle", "랩 프로젝트")
        click(a, "createSpace")
        assert "랩 프로젝트" in a.locator(".spaceTitle").inner_text()

        # Owning a space is no permission to invite, and an administrator gives it.
        assert "우리 가족" in a.locator(".spaceTitle").inner_text()
        assert not a.locator('[data-v="admin"]').count()
        click(a, "members")
        assert not a.locator('[data-a="inviteRoom"]').count()
        a.get_by_text("서버 관리자에게 요청하세요").wait_for()
        click(a, "close")
        click(c, "refreshSpace")
        member(c, "지수", "setInviter")
        c.locator("#members .line", has_text="초대 가능").wait_for()
        click(a, "refreshSpace")
        click(a, "members")
        a.locator('[data-a="inviteRoom"]').wait_for()
        click(a, "close")
        # The administrator's role shows the page on the member's computer at its next refresh.
        member(c, "지수", "askAdmin")
        click(c, "setAdmin")
        c.locator("#members .line", has_text="관리자").nth(1).wait_for()
        click(a, "refreshSpace")
        click(a, "spaceTab", "admin")
        a.locator('#members .line', has_text="서버 컴퓨터").wait_for()
        assert not a.locator("#members .line", has_text="서버 컴퓨터").locator('[data-a="memberMenu"]').count()
        shot(a, "admin-member")
        member(c, "지수", "askAdmin")
        click(c, "setAdmin")
        member(c, "지수", "setInviter")
        click(a, "refreshSpace")
        a.locator('[data-v="admin"]').wait_for(state="detached")
        click(a, "spaceTab", "log")

        # The server's answer can take long. The page opens without it, and shows what is known.
        held = []
        a.route("**/api/space*", held.append)
        a.reload()
        click(a, "view", "spaces")
        a.locator(".waiting").wait_for()
        for request in held:
            request.continue_()
        a.unroute("**/api/space*")
        a.locator(".spaceTitle", has_text="랩 프로젝트").wait_for()
        click(a, "view", "home")
        a.evaluate("lastFetched = 0")
        a.route("**/api/space*", lambda request: None)
        click(a, "view", "spaces")
        assert "랩 프로젝트" in a.locator(".spaceTitle").inner_text()
        a.get_by_text("새 기록 확인 중").wait_for()
        a.unroute("**/api/space*")

        # The same account opens on another computer with the nickname and password.
        b = desktop("b")
        click(b, "joinBox")
        enter_code(b, access)
        b.fill("#loginName", "지수")
        b.fill("#loginPass", "wrong password")
        click(b, "login")
        b.get_by_text("맞지 않습니다").wait_for()
        b.fill("#loginPass", "correct horse")
        b.press("#loginPass", "Enter")
        b.locator(".spaceTitle", has_text="랩 프로젝트").wait_for()

        # The journal stays on this computer until the user turns syncing on.
        def write(page, text, box="#work"):
            click(page, "view", "home")
            page.fill(box + " .cm-content", text)
            page.get_by_text("저장됨", exact=True).wait_for()

        def sync_now(name):
            """What the app does by itself some seconds after a change or when its window comes to the front."""
            url = (tmp / name / ".active").read_text() + "api/sync"
            request = urllib.request.Request(url, json.dumps({"op": "now"}).encode(), {"X-Dayfolio": "1"})
            return json.load(urllib.request.urlopen(request, timeout=20))["sync"]

        write(a, "연구실에서 쓴 글")
        a.set_input_files("#files", [{"name": "result.csv", "mimeType": "text/csv", "buffer": b"x,y\n1,2\n"}])
        a.locator(".fileline").wait_for()
        assert not (tmp / "server/hub/journals").exists()
        write(b, "집에서 쓴 글", "#learn")
        for page, name in ((a, "a"), (b, "b")):
            click(page, "view", "backup")
            shot(page, "sync-off-" + name)
            click(page, "syncOn")
            click(page, "syncJoin")
            page.get_by_role("button", name="지금 동기화").wait_for()
            shot(page, "sync-on-" + name)
        sync_now("a")
        for page in (a, b):
            click(page, "view", "home")
            expect(page.locator("#work")).to_have_js_property("value","연구실에서 쓴 글")
            expect(page.locator("#learn")).to_have_js_property("value","집에서 쓴 글")
        b.locator(".fileline").wait_for(state="attached")
        for _ in range(50):
            if not sync_now("b")["missing"]:
                break
            b.wait_for_timeout(100)
        assert any(p.read_bytes() == b"x,y\n1,2\n" for p in (tmp / "b/objects").iterdir())

        # Text arrives while the user writes on the same day. Neither the text nor the typing is lost.
        write(a, "연구실에서 쓴 글\n측정 끝")
        b.locator("#work .cm-content").click()
        b.keyboard.press("Control+End")
        b.keyboard.press("End")
        b.keyboard.type("\n저녁에")
        sync_now("a"), sync_now("b")
        b.keyboard.type(" 정리")
        b.wait_for_timeout(1200)
        b.keyboard.type("함")
        b.wait_for_timeout(1200)
        b.locator("#work .cm-content").blur()
        both = "연구실에서 쓴 글\n측정 끝\n저녁에 정리함"
        expect(b.locator("#work")).to_have_js_property("value",both, timeout=8000)
        sync_now("b"), sync_now("a")
        a.locator("#work .cm-content").blur()
        expect(a.locator("#work")).to_have_js_property("value",both, timeout=8000)

        # What is written on a paper, asked about it and translated of it is on the other computer, too.
        a.set_input_files("#files", [{"name": "paper.pdf", "mimeType": "application/pdf", "buffer": paper}])
        a.locator(".fileline", has_text="paper.pdf").wait_for(state="attached")
        a.get_by_text("저장됨", exact=True).wait_for()

        def exchange(*names):
            for name in names:
                sync_now(name)

        def until(page, js, look=True):
            if look:
                page.evaluate("dispatchEvent(new Event('focus'))")
            for _ in range(80):  # the page forbids what wait_for_function does
                if page.evaluate(js):
                    return
                page.wait_for_timeout(100)
            raise AssertionError(js, page.evaluate(js.split(" === ")[0]))

        def ask(page, text):
            page.fill("#askText", text)
            page.press("#askText", "Enter")

        said = "[...document.querySelectorAll('#askLog > *')].map(e => e.innerText.trim().split('\\n')[0]).join()"
        exchange("a", "b", "b")
        until(b, "allFiles().some(x => x.f.name === 'paper.pdf')")
        for page in (a, b):
            until(page, "!app.sync.missing.length", False)
            page.evaluate("openPdf(paperBySha(materialID(allFiles().find(x => x.f.name === 'paper.pdf').f).slice(0, 12)))")
            page.locator("#pdfReader .textLayer span").first.wait_for()
            page.evaluate("showBeside('ask')")
            page.locator(".paperAsk [data-a=lockBox]").wait_for()
        a.locator(".paperAsk [data-a=lockBox]").click()
        a.evaluate("""() => {
            const s = document.querySelector('#pdfReader .textLayer span').firstChild;
            document.querySelector('.pdfScroll').focus();
            getSelection().setBaseAndExtent(s, 0, s, s.length);
            document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        }""")
        a.locator(".pdfSel .mark").click()
        a.locator(".pdfMarks > *").first.wait_for()
        until(a, "saved === version", False)
        exchange("a", "b")
        b.evaluate("dispatchEvent(new Event('focus'))")
        b.locator(".pdfMarks > *").first.wait_for()
        if os.name != "nt":  # the stand-in is a script with an interpreter of its own
            a.locator("[data-ai=consent]").click()
            ask(a, "첫 질문")
            until(a, said + " === '첫 질문,답: 첫 질문'", False)
            exchange("a", "b")
            until(b, said + " === '첫 질문,답: 첫 질문'")
            assert b.evaluate("app.localOnly") and not b.locator("#askText, [data-ai=consent]").count()
            # Manual refresh can replace app.sync before its change notification arrives.
            b.evaluate("""async () => {
                const P = talksOf(reader.paper.sha);
                P.open.messages.pop();
                P.heard = -1;
                await reloadData();
            }""")
            until(b, said + " === '첫 질문,답: 첫 질문'", False)
            b.locator(".paperAsk [data-a=lockBox]").click()
            shot(b, "paper-synced")

            # They arrive under what is being typed, and beside an answer that is on its way.
            b.locator("[data-ai=consent]").click()
            b.locator("#askText").click()
            b.keyboard.type("쓰던 ")
            # A synced box and its comment appear even when the reader keeps the question field focused.
            a.evaluate("""() => {
                const s = document.querySelector('#pdfReader .textLayer span').firstChild;
                document.querySelector('.pdfScroll').focus();
                getSelection().setBaseAndExtent(s, 0, s, s.length);
                document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            }""")
            a.locator(".pdfSel .box").click()
            a.locator(".noteCard .cm-content").fill("상자에 남긴 메모")
            a.locator(".noteCard .cm-content").blur()
            until(a, "saved === version", False)
            exchange("a", "b")
            b.locator(".pdfPen path").first.wait_for()
            until(b, "paperMarks().notes.some(n=>n.shape==='box' && n.comment==='상자에 남긴 메모')", False)
            assert b.evaluate("document.activeElement.id==='askText'") and b.input_value("#askText")=="쓰던 "
            ask(a, "둘째")
            until(a, said + ".endsWith('답: 둘째')", False)
            exchange("a", "b")
            until(b, said + " === '첫 질문,답: 첫 질문,둘째,답: 둘째'")
            b.keyboard.type("말")
            assert b.input_value("#askText") == "쓰던 말"
            # It stays about its own passage, or about none, when the last question from elsewhere is about another.
            pinned = "pinnedIn(talksOf(reader.paper.sha).open)?.passage || ''"
            b.evaluate("Object.assign(talksOf(reader.paper.sha).open, { pin: { passage: 'We align', page: 1, nth: 1 }, unpinned: false })")
            a.evaluate("sendAsk('어디', Object.assign(talksOf(reader.paper.sha).open, { about: { passage: 'the traces', page: 1, nth: 1 } }))")
            until(a, said + ".endsWith('답: 어디')", False)
            exchange("a", "b")
            until(b, said + ".endsWith('답: 어디')")
            assert b.evaluate(pinned) == "We align" and b.input_value("#askText") == "쓰던 말"
            for page in (a, b):
                page.evaluate("Object.assign(talksOf(reader.paper.sha).open, { pin: null, unpinned: true })")
            ask(b, "기다려")
            for _ in range(80):
                if any("기다려" in x.read_text("utf-8") for x in (tmp / "b/assistant").rglob("chat-*.json")):
                    break
                b.wait_for_timeout(100)
            ask(a, "셋째")
            until(a, said + ".endsWith('답: 셋째')", False)
            exchange("a", "b")
            b.evaluate("dispatchEvent(new Event('focus'))")
            b.locator("#askText").fill("다음 말")
            b.wait_for_timeout(300)
            assert b.locator("[data-ai=stop]").count() and "셋째" not in b.evaluate(said)
            (tmp / "bin/go").touch()
            every = "기다려,답: 기다려"
            until(b, said + " === '첫 질문,답: 첫 질문,둘째,답: 둘째,the traces,답: 어디," + every + ",셋째,답: 셋째'", False)
            assert b.input_value("#askText") == "다음 말"
            exchange("b", "a")
            until(a, said + " === '첫 질문,답: 첫 질문,둘째,답: 둘째,the traces,답: 어디," + every + ",셋째,답: 셋째'")
            a.evaluate("dropTalk(talksOf(reader.paper.sha).open.id)")
            a.evaluate("showBeside('translation')")
            a.locator("[data-ai=translate]").click()
            a.locator("#pdfReader .paperTranslation", has_text="답: ").wait_for()
            exchange("a", "b")
            until(b, "!talksOf(reader.paper.sha).chats.some(c => c.messages.length)")
            assert b.input_value("#askText") == "다음 말" and b.locator("#askLog > .aiEmpty").count()
            b.evaluate("showBeside('translation')")
            b.locator("#pdfReader .paperTranslation", has_text="답: ").wait_for()
            # One that is deleted while the conversations are being read again does not come back on the screen.
            b.evaluate("showBeside('ask')")
            ask(b, "지울 것")
            until(b, said + " === '지울 것,답: 지울 것'", False)
            b.evaluate("""async () => {
                const { sha } = reader.paper, P = talksOf(sha), real = api;
                let go;
                api = (name, v) => real(name, v).then((x) => (v.op ? x : new Promise((r) => (go = () => r(x)))));
                P.heard = -1;
                const heard = hearTalks(sha);
                while (!go) await new Promise((r) => setTimeout(r, 10));
                const late = go;
                await dropTalk(P.open.id);
                api = real;
                late();
                await heard;
            }""")
            assert b.evaluate("talksOf(reader.paper.sha).chats.every(c => !c.messages.length)")
        for page in (a, b):
            page.evaluate("closePdf()")

        # A new computer needs only the nickname and password.
        e = desktop("e")
        click(e, "view", "backup")
        click(e, "syncOn")
        enter_code(e, access, "syncCode")
        shot(e, "sync-login")
        e.fill("#syncName", "지수")
        e.fill("#syncPass", "correct horse")
        e.press("#syncPass", "Enter")
        e.get_by_role("button", name="지금 동기화").wait_for()
        click(e, "view", "home")
        assert e.locator("#work").evaluate("e=>e.value") == both
        shot(e, "sync-home")
        if os.name != "nt":
            until(e, "!app.sync.missing.length", False)
            e.evaluate("openPdf(paperBySha(materialID(allFiles().find(x=>x.f.name==='paper.pdf').f).slice(0,12)))")
            e.locator(".pdfPen path").first.wait_for()
            e.evaluate("showBeside('translation')")
            e.locator(".paperTranslation .md", has_text="답: ").wait_for()
            assert e.evaluate("app.localOnly") and not e.locator(".paperTranslation [data-ai=translate]").count()
            e.evaluate("closePdf()")
        for path in (tmp / "server/hub").rglob("*"):
            assert not path.is_file() or "연구실에서".encode() not in path.read_bytes(), path

        # The administrator sets a password, closes sign-up and lets a member back in.
        click(c, "view", "spaces")
        click(c, "serverSettings")
        shot(c, "settings")
        click(c, "passwordBox")
        c.fill("#newPass", "짧음")
        c.fill("#newPassAgain", "짧음")
        click(c, "savePassword")
        click(c, "signups")
        member(c, "지수", "resetLogin")
        shot(c, "reset")
        code = c.input_value("#joinCode")
        click(c, "close")
        d = desktop("d")
        click(d, "joinBox")
        enter_code(d, access)
        click(d, "signupBox")
        d.fill("#signName", "외부인")
        d.fill("#signPass", "long enough")
        d.fill("#signPassAgain", "long enough")
        click(d, "signup")
        d.get_by_text("지금은 새로 가입할 수 없습니다").wait_for()
        click(d, "close")
        click(d, "joinBox")
        enter_code(d, code)
        assert "랩 프로젝트" in d.locator(".spaceTitle").inner_text()

        # Nobody can open the journal on the server without the old password. The member can start it again.
        def new_password(page, text):
            click(page, "view", "spaces")
            click(page, "serverSettings")
            click(page, "passwordBox")
            page.fill("#newPass", text)
            page.fill("#newPassAgain", text)
            click(page, "savePassword")

        new_password(d, "new password")
        d.get_by_text("서버에 있는 일지 사본을 먼저 지우세요").wait_for()
        click(d, "close")
        click(d, "view", "backup")
        click(d, "syncOn")
        shot(d, "sync-password")
        click(d, "syncClear")
        click(d, "syncErase")
        d.get_by_text("비밀번호를 새로 정하세요").wait_for()
        new_password(d, "new password")
        click(d, "view", "backup")
        click(d, "syncOn")
        click(d, "syncJoin")
        d.get_by_role("button", name="지금 동기화").wait_for()
        click(a, "view", "backup")
        click(a, "syncNow")
        a.get_by_text("동기화가 꺼졌습니다").wait_for()
        click(a, "syncOn")
        a.fill("#syncPass", "new password")
        a.press("#syncPass", "Enter")
        a.get_by_role("button", name="지금 동기화").wait_for()
        assert sync_now("d")["error"] == ""
        click(d, "view", "home")
        expect(d.locator("#work")).to_have_js_property("value",both)
        click(d, "view", "spaces")
        click(d, "serverSettings")
        click(d, "signOut")
        click(d, "confirmOut")
        d.locator("#loginName").wait_for()
        d.get_by_role("heading", name="우리 가족").wait_for()
        assert json.loads((tmp / "d/rooms.json").read_text())["Client"]["Token"] == ""
        # An open page empties when the account behind it is revoked.
        click(a, "view", "spaces")
        a.locator('[data-v="friends"]').wait_for()
        click(c, "refreshSpace")
        click(c, "spaceTab", "admin")
        member(c, "지수", "askRevoke")
        click(c, "revoke")
        c.locator("#members .groupHead", has_text="1명").wait_for()
        a.evaluate("lastFetched = 0; checkRoom()")
        a.locator('[data-a="forgetHub"]').wait_for()

        saved = (tmp / "server/hub/hub.json").read_text()
        assert "correct horse" not in saved and "짧음" not in saved
        assert not errors, errors
        print("Sign-up, sign-in, journal sync, password recovery, closed sign-up OK")
    except BaseException:
        for page in browser.contexts and [p for x in browser.contexts for p in x.pages]:
            print(page.locator("body").inner_text()[-300:], "\n--")
        raise
    finally:
        browser.close()
        for p in running:
            p.terminate()
            p.wait()
