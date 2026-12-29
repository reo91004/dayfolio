"""Dayfolio release builds. Requires Go and rcodesign (or Apple's codesign)."""
from pathlib import Path
import os, plistlib, shutil, stat, struct, subprocess, sys, tempfile, zipfile

root=Path(__file__).resolve().parent
os.chdir(root)
out=Path(sys.argv[1] if len(sys.argv)>1 else "dist").resolve()
out.mkdir(parents=True,exist_ok=True)

def build(osname,arch,dst):
    flags="-s -w"
    if osname=="windows":
        flags+=" -H=windowsgui"
    env=dict(os.environ,GOOS=osname,GOARCH=arch,CGO_ENABLED="0")
    subprocess.run(["go","build","-buildvcs=false","-trimpath","-ldflags="+flags,"-o",str(dst),"."],check=True,env=env)

def bundle(dir):
    bundle=dir/"Dayfolio.app"
    contents=bundle/"Contents"
    mac=contents/"MacOS"
    res=contents/"Resources"
    mac.mkdir(parents=True)
    res.mkdir()
    exe=mac/"Dayfolio"
    header=bytearray(struct.pack(">II",0xcafebabe,2))
    data=bytearray()
    for arch in ["amd64","arm64"]:
        f=dir.parent/("bin_"+arch)
        build("darwin",arch,f)
        chunk=f.read_bytes()
        cpu,sub=struct.unpack_from("<II",chunk,4)
        pos=((48+len(data)+16383)//16384)*16384
        header.extend(struct.pack(">IIIII",cpu,sub,pos,len(chunk),14))
        data.extend(bytes(pos-48-len(data)))
        data.extend(chunk)
    exe.write_bytes(header+data)
    exe.chmod(0o755)
    shutil.copy("Dayfolio.icns",res)
    (contents/"Info.plist").write_bytes(plistlib.dumps({
     "CFBundleName":"Dayfolio","CFBundleDisplayName":"Dayfolio",
     "CFBundleIdentifier":"local.dayfolio.research","CFBundleExecutable":"Dayfolio",
     "CFBundleIconFile":"Dayfolio.icns","CFBundlePackageType":"APPL",
     "CFBundleVersion":"3","CFBundleShortVersionString":"1.2.0",
     "LSMinimumSystemVersion":"12.0","LSUIElement":True,"NSHighResolutionCapable":True,
     "NSDocumentsFolderUsageDescription":"지정한 연구 저장소를 읽고 백업을 저장합니다.",
     "NSDownloadsFolderUsageDescription":"선택한 연구 기록과 백업을 관리합니다.",
     "NSDesktopFolderUsageDescription":"지정한 연구 저장소와 백업 폴더에 접근합니다.",
     "NSLocalNetworkUsageDescription":"선택한 연구 서버와 SSH로 연결합니다."
    }))
    if shutil.which("rcodesign"):
        subprocess.run(["rcodesign","sign",str(bundle)],check=True)
        from verify_bundle import verify
        verify(bundle)
    else:
        subprocess.run(["codesign","--force","--sign","-",str(bundle)],check=True)
        subprocess.run(["codesign","--verify","--deep","--strict",str(bundle)],check=True)

def package(d,n):
    with zipfile.ZipFile(out/(n+".zip"),"w",zipfile.ZIP_DEFLATED,compresslevel=7) as z:
        for f in sorted(d.rglob("*")):
            if f.is_file():
                z.write(f,Path(n)/f.relative_to(d))
    print("Built",n)

if __name__=="__main__":
    with tempfile.TemporaryDirectory() as td:
        tmp=Path(td)
        for system in ["Mac","Windows","Source"]:
            d=tmp/system
            d.mkdir()
            if system=="Source":
                for ext in [".gitignore","*.go","*.mod","*.syso","*.py","*.js","*.icns","*.md"]:
                    for f in root.glob(ext):
                        shutil.copy(f,d)
                for sub in ["web","tests"]:
                    shutil.copytree(sub,d/sub,ignore=shutil.ignore_patterns("__pycache__"))
            elif system=="Mac":
                bundle(d)
            else:
                build("windows","amd64",d/"Dayfolio.exe")
            shutil.copy("dayfolio_remote.py",d)
            shutil.copytree("licenses",d/"licenses")
            shutil.copy("START.txt",d)
            shutil.copy("NETBIRD.txt",d)
            shutil.copy("slack-app.json",d)
            package(d,"Dayfolio-1.2-"+system)
