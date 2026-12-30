"""Update a running app and a running server to a newer build from a local release server. Needs Go and Python 3.10."""
import functools, hashlib, http.server, json, os, platform, shutil, subprocess, sys, tempfile, threading, time, urllib.request
from pathlib import Path

root = Path(__file__).resolve().parent.parent
mac, win = sys.platform == "darwin", os.name == "nt"
arch = "arm64" if platform.machine() in ("arm64", "aarch64") else "amd64"
asset = "Dayfolio-mac.zip" if mac else "Dayfolio-windows.exe" if win else "Dayfolio-linux-" + arch

with tempfile.TemporaryDirectory(prefix="dayfolio-update-", ignore_cleanup_errors=win) as tmp:
    tmp = Path(tmp).resolve()
    web = tmp / "web"
    web.mkdir()
    quiet = type("Quiet", (http.server.SimpleHTTPRequestHandler,), {"log_message": lambda *a: None})
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(quiet, directory=web))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}/"

    def build(version, folder):
        """Returns what a user installs and the program inside it."""
        exe = folder / ("Dayfolio.app/Contents/MacOS/Dayfolio" if mac else "Dayfolio.exe" if win else "dayfolio")
        exe.parent.mkdir(parents=True)
        flags = f"-X main.version={version} -X main.updateAPI={base}latest"
        subprocess.run(["go", "build", "-buildvcs=false", "-ldflags=" + flags, "-o", exe, "./app"], cwd=root, check=True)
        return folder / "Dayfolio.app" if mac else exe, exe

    fresh, _ = build("1.0.1", tmp / "new")
    if mac:
        subprocess.run(["ditto", "-c", "-k", "--keepParent", fresh, web / asset], check=True)
    else:
        shutil.copy(fresh, web / asset)
    data = (web / asset).read_bytes()

    def publish(digest):
        (web / "latest").write_text(json.dumps({"tag_name": "v1.0.1", "html_url": base, "assets": [
            {"name": asset, "browser_download_url": base + asset, "size": len(data), "digest": "sha256:" + digest}]}))

    def call(url, key, **body):
        r = urllib.request.Request(url + "api/" + key, json.dumps(body).encode(), {"X-Dayfolio": "1"})
        try:
            with urllib.request.urlopen(r, timeout=60) as res:
                return json.load(res)
        except urllib.error.HTTPError as e:
            return json.load(e)

    def check(name, *args):
        home, folder = tmp / (name + "-data"), tmp / name
        program, exe = build("1.0.0", folder)
        # A pinned Dock icon follows the app's folder, which an update must therefore keep.
        pinned = mac and program.stat().st_ino
        log = open(tmp / (name + ".log"), "wb")
        p = subprocess.Popen([exe, *args], env={**os.environ, "DAYFOLIO_HOME": str(home)}, stdout=log, stderr=log)
        try:
            active = home / ".active"
            for _ in range(100):
                if active.exists() and active.read_text():
                    break
                time.sleep(0.1)
            url = active.read_text()
            publish("0" * 64)
            assert "손상" in call(url, "update", write=True)["error"]
            assert call(url, "status")["version"] == "1.0.0"
            publish(hashlib.sha256(data).hexdigest())
            assert call(url, "update")["available"]
            assert call(url, "update", write=True) == {"version": "1.0.1", "restarting": True}
            for _ in range(150):
                time.sleep(0.2)
                try:
                    if call(url, "status")["version"] == "1.0.1":
                        break
                except OSError:
                    pass
            else:
                raise AssertionError("the new version did not take over the same address")
            assert not call(url, "update")["available"]
            assert win or p.poll() is None
            left = [f.name for f in folder.iterdir() if f.name.startswith(".dayfolio-update-")]
            assert not left, left
            assert not mac or program.stat().st_ino == pinned, "the update replaced the app's folder"
            if args[0] == "hub":
                assert call(url, "space", op="get")["people"]
            print(name, "update OK")
        except BaseException:
            print((tmp / (name + ".log")).read_text(errors="replace"))
            raise
        finally:
            if win:
                # The restarted program is a new process. Stop only the copy inside this test folder.
                stop = f"Get-Process Dayfolio | Where-Object Path -eq '{exe}' | Stop-Process -Force -PassThru | Wait-Process"
                subprocess.run(["powershell", "-NoProfile", "-Command", stop], capture_output=True)
            p.kill()
            p.wait()
            log.close()

    check("app", "--no-open")
    check("hub", "hub", "127.0.0.1", "owner")
