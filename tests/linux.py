"""The Linux window. Run on a display of its own with a window manager and a session bus:
  xvfb-run -a dbus-run-session sh -c 'openbox & python tests/linux.py'
DAYFOLIO_BIN is a release build (go build -tags window ./app). Needs xdotool, wmctrl, ImageMagick, ss."""
import os, subprocess, tempfile, time
from pathlib import Path

app = os.environ["DAYFOLIO_BIN"]
shot = os.environ.get("DAYFOLIO_SHOT", "linux-window.png")

# Stands in for the Go program, to reach the cases the real page does not produce on demand.
FAKE = r'''#!/usr/bin/env python3
import http.server, os, sys, threading
seen = os.environ["FAKE_SEEN"]
def note(s):
    with open(seen, "a") as f: f.write(s + "\n")
case = os.environ["FAKE_CASE"]
if sys.argv[1:] != ["--shell"]:
    note("restarted"); sys.exit(0)
if case == "fail":
    sys.exit("fake engine failure")
if case == "stops":
    threading.Timer(3, lambda: os._exit(1)).start()
if case == "restart":
    print("http://127.0.0.1:9/x/", flush=True); sys.exit(75)
PAGE = """<script>
let n = 0
window.readyToClose = () => [Promise.resolve(false), new Promise(() => {}), Promise.resolve(true)][n++]
setTimeout(() => { window.open('%s'); location.href = '%s' }, 300)
setTimeout(() => fetch('stayed'), 2000)
</script>"""
if case == "print":
    # Like the app, the page keeps a request open and then asks to print.
    PAGE = "<script>new EventSource('events'); setTimeout(() => print(), 500)</script>%.0s%.0s"
if case == "zoom":
    PAGE = """<script>const wide = innerWidth; webkit.messageHandlers.zoom.postMessage(1.5)
    window.readyToClose = () => Promise.resolve(true)
    setTimeout(() => fetch('zoom-' + Math.round(10 * wide / innerWidth)), 1000)</script>%.0s%.0s"""
if case == "stops":
    PAGE = "<script>window.readyToClose = () => Promise.resolve(true)</script>%.0s%.0s"
class Page(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        if self.path.endswith("/events"):
            self.send_response(200); self.send_header("Content-Type", "text/event-stream"); self.end_headers()
            self.wfile.flush(); threading.Event().wait()
        note(("outside " if self.server is outside else "") + self.path + " " + self.headers["User-Agent"])
        self.send_response(200); self.send_header("Content-Type", "text/html"); self.end_headers()
        away = "http://127.0.0.1:%d/" % outside.server_port
        self.wfile.write((PAGE % (away, away)).encode())
outside = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
inside = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
for s in (outside, inside): threading.Thread(target=s.serve_forever, daemon=True).start()
print("http://127.0.0.1:%d/x/" % inside.server_port, flush=True)
sys.stdin.read()
'''


def out(*cmd):
    return subprocess.run(cmd, capture_output=True, text=True).stdout


def wait(what, check, seconds=30):
    end = time.time() + seconds
    while time.time() < end:
        v = check()
        if v:
            return v
        time.sleep(0.2)
    subprocess.run(["import", "-window", "root", shot])
    raise AssertionError(what + "\n" + out("wmctrl", "-lx") + out("ps", "-ef"))


def windows(title="Dayfolio"):
    return [l for l in out("wmctrl", "-lx").splitlines() if l.split(None, 4)[-1] == title]


def running():
    """Processes of the app, the window and its web engine."""
    return out("pgrep", "-af", "dayfolio/window|WebKit|" + app + "|fake-engine").strip()


def close():
    subprocess.run(["wmctrl", "-F", "-c", "Dayfolio"], check=True)


def send(title, key):
    subprocess.run(["xdotool", "search", "--onlyvisible", "--name", "^" + title + "$", "windowactivate", "--sync"], check=True)
    # On its own: chained after the search, xdotool sends a synthetic event, which GTK ignores.
    subprocess.run(["xdotool", "key", key], check=True)


def press(title, key):
    wait("no dialog " + title, lambda: windows(title))
    time.sleep(0.5)
    send(title, key)
    wait("dialog stayed " + title, lambda: not windows(title))


with tempfile.TemporaryDirectory() as tmp:
    tmp = Path(tmp)
    env = {**os.environ, "DAYFOLIO_HOME": str(tmp / "data"), "XDG_CACHE_HOME": str(tmp / "cache")}

    # The real app: one window with the page, a second start adds nothing, closing leaves nothing.
    first = subprocess.Popen([app], env=env)
    wait("no window", windows)
    assert "dayfolio.dayfolio" in windows()[0], windows()
    active = tmp / "data" / ".active"
    wait("no engine", lambda: active.exists() and active.read_text())
    port = active.read_text().split(":")[2].split("/")[0]
    # The page keeps a connection for change notices open, held by WebKit's network process.
    linked = lambda: [l for l in out("ss", "-tnp", "state", "established", "dport = :" + port).splitlines() if "WebKit" in l]
    wait("the page did not connect", linked)
    time.sleep(8)
    assert linked(), "the page did not stay connected"
    assert subprocess.run([app], env=env, timeout=20).returncode == 0
    time.sleep(1)
    assert len(windows()) == 1, windows()
    assert len(out("pgrep", "-f", app + " --shell").split()) == 1, running()
    subprocess.run(["import", "-window", "root", shot], check=True)
    close()
    assert first.wait(20) == 0
    wait("processes left:\n" + running(), lambda: not running(), 20)
    assert "width=" in (tmp / "data" / "window.ini").read_text()
    print("window, second start, close OK")

    program = tmp / "cache" / "dayfolio" / "window"
    fake = tmp / "fake-engine"
    fake.write_text(FAKE)
    fake.chmod(0o755)

    def start(case):
        seen = tmp / (case + ".seen")
        seen.write_text("")
        p = subprocess.Popen([program, fake, tmp / "data", tmp / "none.svg"], env={**env, "FAKE_CASE": case, "FAKE_SEEN": str(seen)})
        return p, seen

    p, seen = start("page")
    wait("page not loaded", lambda: "/x/stayed" in seen.read_text())
    assert "DayfolioApp" in seen.read_text() and "outside" not in seen.read_text(), seen.read_text()
    close()  # the page says something would be lost
    press("Dayfolio 확인", "Escape")
    began = time.time()
    close()  # the page never answers
    wait("no question after silence", lambda: windows("Dayfolio 확인"))
    assert time.time() - began > 4
    press("Dayfolio 확인", "Escape")
    assert windows()
    close()  # everything is saved
    assert p.wait(20) == 0
    wait("processes left:\n" + running(), lambda: not running(), 20)
    print("navigation, user agent, close questions OK")

    p, seen = start("zoom")
    wait("the page kept its size: " + seen.read_text(), lambda: "/x/zoom-15" in seen.read_text())
    close()
    assert p.wait(20) == 0
    print("page size OK")

    p, seen = start("print")
    press("Print", "Escape")
    close()
    assert p.wait(20) == 0
    wait("processes left:\n" + running(), lambda: not running(), 20)
    print("window.print() OK")

    p, seen = start("stops")
    press("Dayfolio 오류", "Escape")
    time.sleep(1)
    assert windows() and p.poll() is None, "the window must stay so that typed text can be copied"
    close()  # the page still answers without its engine
    assert p.wait(20) == 0
    wait("processes left:\n" + running(), lambda: not running(), 20)
    print("engine stopped while open OK")

    p, seen = start("fail")
    press("Dayfolio 오류", "Escape")
    p.wait(20)
    assert "fake engine failure" in (tmp / "data" / "window.log").read_text()
    p, seen = start("restart")
    assert p.wait(20) == 0
    assert seen.read_text() == "restarted\n"
    wait("processes left:\n" + running(), lambda: not running(), 20)
    print("engine failure, restart after update OK")
