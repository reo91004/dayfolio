"""Open the built macOS app, check that its window really shows the page, and quit it. Usage: mac.py Dayfolio.app"""
import atexit, json, os, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path

app = Path(sys.argv[1]).resolve()

def until(what, check, seconds=20):
    end = time.time() + seconds
    while time.time() < end:
        v = check()
        if v:
            return v
        time.sleep(0.2)
    raise SystemExit("timed out: " + what)

def running(name):
    out = subprocess.run(["pgrep", "-f", str(app / "Contents/MacOS" / name)], capture_output=True, text=True).stdout
    return out.split()

def connected(port):
    out = subprocess.run(["lsof", "-nP", f"-iTCP@127.0.0.1:{port}", "-sTCP:ESTABLISHED", "-Fc"], capture_output=True, text=True).stdout
    return "ccom.apple.WebKit" in out

assert not running("Dayfolio"), "Quit this app first. The test ends every copy of it."
with tempfile.TemporaryDirectory() as home:
    subprocess.run(["open", "-n", "--env", "DAYFOLIO_HOME=" + home, app], check=True)
    atexit.register(subprocess.run, ["pkill", "-f", str(app / "Contents/MacOS/Dayfolio")])
    active = Path(home, ".active")
    until("engine", active.exists)
    url = active.read_text()
    port = url.split(":")[2].split("/")[0]
    # The page opens this lasting connection only after it has drawn itself.
    until("page", lambda: connected(port))
    time.sleep(2)
    assert connected(port), "the page did not stay connected"
    req = urllib.request.Request(url + "api/status", b"{}", {"X-Dayfolio": "1"})
    exe = json.load(urllib.request.urlopen(req))["exe"]
    assert exe.endswith("/Contents/MacOS/Dayfolio"), exe
    if os.getenv("SHOTS"):
        subprocess.run(["screencapture", "-x", os.environ["SHOTS"] + "/mac.png"], check=True)
    if len(sys.argv) > 2:
        sys.exit(input("Running. Press Enter to stop checking.") and 0)
    # A second start uses the open window.
    subprocess.run(["open", "--env", "DAYFOLIO_HOME=" + home, app], check=True)
    time.sleep(1)
    assert len(running("DayfolioApp")) == 1
    # A crashed window must not leave the engine behind.
    subprocess.run(["pkill", "-f", str(app / "Contents/MacOS/DayfolioApp")], check=True)
    until("engine stops", lambda: not running("Dayfolio"), 10)
print("macOS window, single start, engine stop OK")
