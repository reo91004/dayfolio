"""Verify the headless server starts and can pair a desktop with no browser on the host.
Set HUB_IP to this computer's NetBird address to test the real network path."""
import os, subprocess, tempfile, json, time
from pathlib import Path
import urllib.request
ip=os.getenv("HUB_IP","127.0.0.1")
with tempfile.TemporaryDirectory() as temp:
    host={**os.environ,"DAYFOLIO_HOME":temp+"/server"}
    user={**os.environ,"DAYFOLIO_HOME":temp+"/client"}
    cmd=os.environ["DAYFOLIO_BIN"]
    srv=subprocess.Popen([cmd,'hub',ip,'owner','--pair'],env=host,stdout=subprocess.PIPE)
    app=subprocess.Popen([cmd,'--no-open'],env=user,stdout=subprocess.PIPE)
    def call(op,**data):
        r=urllib.request.Request(url+'api/space',data=json.dumps({"op":op,**data}).encode(),headers={'X-Dayfolio':'1','Content-Type':'application/json'})
        with urllib.request.urlopen(r,timeout=12) as resp:return json.load(resp)
    try:
        url=app.stdout.readline().decode().strip()
        assert b'47831' in srv.stdout.readline()
        srv.stdout.readline()
        secret=srv.stdout.readline().decode().strip()
        assert secret.startswith('DF1-')
        for arg in ('status', 'off'):
            assert '내부 연결만' in subprocess.check_output([cmd,'relay',arg],env=host).decode()
        team=call('join',token=secret)
        assert team['people'][team['me']]['admin']
        secret2=subprocess.check_output([cmd,'pair'],env=host).decode().splitlines()[-1]
        assert secret2.startswith('DF1-') and secret!=secret2
        assert len(call("create",mode="project",title="Lab")['rooms'])==1
        srv.terminate();srv.wait()
        srv=subprocess.Popen([cmd,'hub',ip,'owner'],env=host,stdout=subprocess.PIPE)
        assert b'47831' in srv.stdout.readline()
        assert len(call('get')['rooms'])==1
        print('Headless server setup, admin pairing, server restart OK')
    finally:
        for proc in [srv,app]:
            proc.terminate()
            proc.wait()
