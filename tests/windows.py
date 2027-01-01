"""The desktop window on Windows 10/11: one window, saving on close, remembered position, restart after
an update. Needs Go, the WebView2 runtime, playwright and pillow. SHOTS names a folder for screenshots."""
import ctypes, faulthandler, functools, hashlib, http.server, json, os, socket, subprocess, tempfile, threading, time
from ctypes import wintypes
from pathlib import Path
from PIL import ImageGrab
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent.parent
shots = Path(os.environ.get("SHOTS", root / "shots")).resolve()
shots.mkdir(parents=True, exist_ok=True)

# page.evaluate has no timeout of its own. This ends a stuck run and shows where it was.
faulthandler.dump_traceback_later(150, exit=True)
u = ctypes.WinDLL("user32")
u.SetProcessDPIAware()
enum = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
u.EnumWindows.argtypes = [enum, wintypes.LPARAM]
u.MonitorFromRect.restype = wintypes.HANDLE
u.GetForegroundWindow.restype = wintypes.HWND
WM_CLOSE, WM_COMMAND, IDYES, IDNO = 0x10, 0x111, 6, 7
# The app must not hold the pipes of the CI step, or a killed test would leave the step waiting.
QUIET = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}


def windows(cls, title="Dayfolio", more=""):
    found = []

    def see(h, _):
        c, t = ctypes.create_unicode_buffer(64), ctypes.create_unicode_buffer(64)
        u.GetClassNameW(wintypes.HWND(h), c, 64)
        u.GetWindowTextW(wintypes.HWND(h), t, 64)
        if c.value.startswith(cls) and (t.value == title or more and t.value.startswith(more)) and u.IsWindowVisible(wintypes.HWND(h)):
            found.append(h)
        return True

    u.EnumWindows(enum(see), 0)
    return found


def processes():
    out = subprocess.check_output(["tasklist", "/FI", "IMAGENAME eq Dayfolio.exe", "/FO", "CSV", "/NH"], text=True, errors="replace", timeout=20)
    return [line.split('","')[1] for line in out.splitlines() if line.startswith('"Dayfolio.exe"')]


def powershell(script, check=True):
    subprocess.run(["powershell", "-NoProfile", "-Command", script], capture_output=True, check=check, timeout=30)


def until(what, get, seconds=30):
    end = time.time() + seconds
    while time.time() < end:
        v = get()
        if v:
            return v
        time.sleep(0.2)
    raise AssertionError("timed out: " + what)


def post(h, message, w=0):
    u.PostMessageW(wintypes.HWND(h), message, wintypes.WPARAM(w), wintypes.LPARAM(0))


def rect(h):
    r = wintypes.RECT()
    u.GetWindowRect(wintypes.HWND(h), ctypes.byref(r))
    return r.left, r.top, r.right, r.bottom


def press(*keys):
    """Real keystrokes, which go to whatever has the keyboard."""
    for k in keys:
        u.keybd_event(k, u.MapVirtualKeyW(k, 0), 0, 0)
    for k in reversed(keys):
        u.keybd_event(k, u.MapVirtualKeyW(k, 0), 2, 0)
    time.sleep(1)


ALT, CONTROL, ESCAPE, F4, F5, MINUS = 0x12, 0x11, 0x1B, 0x73, 0x74, 0xBD


def shot(name, h):
    u.SetForegroundWindow(wintypes.HWND(h))
    time.sleep(1)
    ImageGrab.grab().save(shots / (name + ".png"))


def gone():
    until("no Dayfolio process left", lambda: not processes())


assert not processes(), "Close Dayfolio first. This test presses keys and closes windows."
with tempfile.TemporaryDirectory(prefix="dayfolio-window-", ignore_cleanup_errors=True) as tmp, sync_playwright() as pw:
    tmp = Path(tmp).resolve()
    web, data = tmp / "web", tmp / "data"
    web.mkdir()
    quiet = type("Quiet", (http.server.SimpleHTTPRequestHandler,), {"log_message": lambda *a: None})
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(quiet, directory=web))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}/"
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    env = {**os.environ, "DAYFOLIO_HOME": str(data), "DAYFOLIO_TEST_DEBUG_PORT": str(port)}

    def build(version, exe):
        flags = f"-H=windowsgui -X main.version={version} -X main.updateAPI={base}latest"
        subprocess.run(["go", "build", "-buildvcs=false", "-trimpath", "-tags", "uitest", "-ldflags=" + flags, "-o", exe, "./app"], cwd=root, check=True, timeout=120)

    exe = tmp / "app" / "Dayfolio.exe"
    build("1.0.0", exe)
    build("1.0.1", web / "Dayfolio-windows.exe")
    fresh = (web / "Dayfolio-windows.exe").read_bytes()
    (web / "latest").write_text(json.dumps({"tag_name": "v1.0.1", "html_url": base, "assets": [
        {"name": "Dayfolio-windows.exe", "browser_download_url": base + "Dayfolio-windows.exe",
         "size": len(fresh), "digest": "sha256:" + hashlib.sha256(fresh).hexdigest()}]}))

    def connect(not_url=None):
        """The page inside the window, over the WebView2 debugging port."""
        end = time.time() + 60
        while time.time() < end:
            try:
                browser = pw.chromium.connect_over_cdp(f"http://127.0.0.1:{port}", timeout=5000)
                for page in browser.contexts[0].pages:
                    if page.url.startswith("http://127.0.0.1:") and page.url != not_url:
                        page.set_default_timeout(10000)
                        page.locator("#work").wait_for()
                        return page
                browser.close()
            except Exception as e:
                last = e
            time.sleep(0.5)
        raise AssertionError(f"the page did not load: {locals().get('last')}")

    def start():
        subprocess.Popen([exe], env=env, **QUIET)
        return until("a window", lambda: windows("Dayfolio"))[0]

    def close(h):
        post(h, WM_CLOSE)
        gone()

    try:
        h = start()
        page = connect()
        assert "DayfolioApp" in page.evaluate("navigator.userAgent")
        shot("window", h)

        # The keyboard reaches the page without a click, and reload keys do nothing.
        until("the window in front", lambda: u.GetForegroundWindow() == h)
        page.evaluate("void (window.marker = 1)")
        for keys in ((F5,), (CONTROL, ord("R"))):
            press(*keys)
            assert page.evaluate("window.marker") == 1, f"the page reloaded on {keys}"
        press(CONTROL, ord("K"))
        page.locator("#search").wait_for()
        press(ESCAPE)
        wide = page.evaluate("innerWidth")
        page.click('[data-zoom="1"]')
        until("a larger page", lambda: abs(page.evaluate("innerWidth") * 1.1 - wide) < 3)
        press(CONTROL, MINUS)
        until("the page in its own size", lambda: page.evaluate("innerWidth") == wide)

        # The table of contents has a window of its own. The keys of the app bring the app to the front from there, and
        # it goes with its page.
        outline = lambda: windows("Chrome_WidgetWin", more="목차표")
        page.locator("#side .projnav").first.click()
        page.click("[data-a=outline]")
        page.click(".inlineOutline [data-do=window]")
        own = until("the outline", outline)[0]
        until("the outline in front", lambda: u.GetForegroundWindow() == own)
        press(ord("A"))
        until("what was written", lambda: page.evaluate("outlineNow().text") == "# a")
        shot("outline", own)
        press(CONTROL, ord("K"))
        page.locator("#search").wait_for()
        until("the app in front", lambda: u.GetForegroundWindow() == h)
        press(ESCAPE)
        page.click("[data-a=outline]")
        page.click(".inlineOutline [data-do=window]")
        until("the outline in front again", lambda: u.GetForegroundWindow() == own)
        post(own, WM_CLOSE)
        until("the page to see it close", lambda: page.evaluate("outlineWindow.closed"))
        page.click("[data-a=outline]")
        page.click(".inlineOutline [data-do=window]")
        until("the outline once more", outline)
        page.reload()
        page.locator("#work").wait_for()
        until("the outline to go with its page", lambda: not outline())

        u.ShowWindow(wintypes.HWND(h), 6)  # minimize
        second = subprocess.Popen([exe], env=env, **QUIET)
        assert second.wait(20) == 0
        until("the first window in front", lambda: not u.IsIconic(wintypes.HWND(h)) and u.GetForegroundWindow() == h)
        assert windows("Dayfolio") == [h] and len(processes()) == 2, processes()

        # The page says something would be lost, then does not answer at all. "No" keeps the window.
        for answer, least in (("async () => false", 0), ("() => new Promise(() => {})", 4)):
            # void: playwright would otherwise call the assigned function and wait for it.
            page.evaluate(f"void (window.readyToClose = {answer})")
            asked = time.time()
            post(h, WM_CLOSE)
            box = until("the question", lambda: windows("#32770"), 15)[0]
            assert time.time() - asked >= least
            shot("question", box)
            post(box, WM_COMMAND, IDNO)
            until("the question to leave", lambda: not windows("#32770"))
            assert windows("Dayfolio") == [h]
        page.reload()
        page.locator("#work").wait_for()

        # Text typed just before closing is saved.
        u.SetWindowPos(wintypes.HWND(h), 0, 40, 30, 900, 650, 0x14)
        page.locator('[data-a="pickprojects"]').first.click()
        page.check('[data-choose="study"]')
        page.locator('[data-a="picksave"]').click()
        page.locator(".lock").wait_for(state="detached")
        before = rect(h)
        page.fill("#work .cm-content", "창을 닫기 직전에 쓴 글")
        close(h)
        assert "창을 닫기 직전에 쓴 글" in (data / "journal.json").read_text(encoding="utf-8")

        h = start()
        assert rect(h) == before, (rect(h), before)
        connect()
        until("the window in front", lambda: u.GetForegroundWindow() == h)
        press(ALT, F4)
        gone()

        saved = json.loads((data / "window.json").read_text())
        saved["Normal"] = {"Left": 30000, "Top": 30000, "Right": 30900, "Bottom": 30650}
        (data / "window.json").write_text(json.dumps(saved))
        h = start()
        r = wintypes.RECT(*rect(h))
        assert u.MonitorFromRect(ctypes.byref(r), 0), rect(h)

        # An update replaces the program. A new window from the new program takes over.
        page = connect()
        old, address = set(processes()), page.url
        until("the window in front", lambda: u.GetForegroundWindow() == h)
        result = page.evaluate("fetch('api/update', {method: 'POST', headers: {'X-Dayfolio': '1'}, body: '{\"Write\": true}'}).then(r => r.json())")
        assert result == {"version": "1.0.1", "restarting": True}, result
        h = until("the new window", lambda: len(set(processes()) - old) == 2 and [w for w in windows("Dayfolio") if w != h], 60)[0]
        page = connect(address)
        assert page.evaluate("fetch('api/status', {method: 'POST', headers: {'X-Dayfolio': '1'}, body: '{}'}).then(r => r.json())")["version"] == "1.0.1"
        until("the new window in front", lambda: u.GetForegroundWindow() == h)
        shot("updated", h)
        close(h)

        def kill(process, command_line):
            powershell(f"Get-CimInstance Win32_Process -Filter \"Name='{process}'\" | "
                       f"Where-Object {{ $_.CommandLine -like '*{tmp.name}*' -and $_.CommandLine -like '{command_line}' }} | "
                       "ForEach-Object { Stop-Process -Id $_.ProcessId -Force }")

        def dismiss(name):
            box = until("the message", lambda: windows("#32770"))[0]
            shot(name, box)
            post(box, WM_CLOSE)
            until("the message to leave", lambda: not windows("#32770"))

        # The server stops under a loaded page: the window keeps the text, and closing it asks first.
        h = start()
        page = connect()
        kill("Dayfolio.exe", "*--shell*")
        dismiss("server-stopped")
        page.fill("#work .cm-content", "서버가 멈춘 뒤에 남은 글")
        post(h, WM_CLOSE)
        box = until("the question", lambda: windows("#32770"), 15)[0]
        post(box, WM_COMMAND, IDNO)
        until("the question to leave", lambda: not windows("#32770"))
        assert windows("Dayfolio") == [h]
        assert page.locator("#work").evaluate("e=>e.value") == "서버가 멈춘 뒤에 남은 글"
        shot("server-kept", h)
        post(h, WM_CLOSE)
        box = until("the question", lambda: windows("#32770"), 15)[0]
        post(box, WM_COMMAND, IDYES)
        gone()

        # The page's process stops: the page is loaded again.
        h = start()
        connect()
        kill("msedgewebview2.exe", "*--type=renderer*")
        dismiss("renderer-stopped")
        connect()
        shot("renderer-back", h)
        close(h)

        # A server that cannot start is explained in a dialog.
        (data / "journal.json").write_text("broken")
        failed = subprocess.Popen([exe], env=env, **QUIET)
        box = until("the error", lambda: windows("#32770"))[0]
        shot("error", box)
        post(box, WM_CLOSE)
        assert failed.wait(20) == 1
        gone()
        print("window OK")
    except BaseException:
        ImageGrab.grab().save(shots / "failure.png")
        print("processes:", processes())
        raise
    finally:
        # Only the copy inside this test folder.
        stop = f"Get-Process Dayfolio -ErrorAction SilentlyContinue | Where-Object Path -eq '{exe}' | Stop-Process -Force -PassThru | Wait-Process"
        powershell(stop, check=False)  # nothing left to stop is the normal case
        server.shutdown()
