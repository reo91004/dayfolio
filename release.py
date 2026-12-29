"""Dayfolio release builds. Run on macOS with Go. Prints every file it makes in dist/."""
from pathlib import Path
import os, plistlib, re, shutil, struct, subprocess, sys, tempfile

root=Path(__file__).resolve().parent
os.chdir(root)
out=Path(sys.argv[1] if len(sys.argv)>1 else "dist").resolve()
out.mkdir(parents=True,exist_ok=True)
version=re.search(r'^var version = "([0-9.]+)"$',Path("update.go").read_text(),re.M)[1]

def build(osname,arch,dst):
    flags="-s -w"
    if osname=="windows":
        flags+=" -H=windowsgui"
    env=dict(os.environ,GOOS=osname,GOARCH=arch,CGO_ENABLED="0")
    subprocess.run(["go","build","-buildvcs=false","-trimpath","-ldflags="+flags,"-o",str(dst),"."],check=True,env=env)

def mac_window(dst):
    # The page needs nothing newer than the systems the app already supports.
    parts=[]
    for arch in ["x86_64","arm64"]:
        parts.append(str(dst)+"-"+arch)
        subprocess.run(["swiftc","-O","-swift-version","5","-target",arch+"-apple-macos13.0","mac/Dayfolio.swift","-o",parts[-1]],check=True)
    subprocess.run(["lipo","-create","-output",str(dst)]+parts,check=True)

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
    mac_window(dir.parent/"window")
    shutil.copy(dir.parent/"window",mac/"DayfolioApp")
    shutil.copy("Dayfolio.icns",res)
    (contents/"Info.plist").write_bytes(plistlib.dumps({
     "CFBundleName":"Dayfolio","CFBundleDisplayName":"Dayfolio",
     "CFBundleIdentifier":"local.dayfolio.research","CFBundleExecutable":"DayfolioApp",
     "CFBundleIconFile":"Dayfolio.icns","CFBundlePackageType":"APPL",
     "CFBundleVersion":version,"CFBundleShortVersionString":version,
     "LSMinimumSystemVersion":"13.0","NSHighResolutionCapable":True,
     "NSAppTransportSecurity":{"NSAllowsLocalNetworking":True},
     "NSDocumentsFolderUsageDescription":"지정한 연구 저장소를 읽고 백업을 저장합니다.",
     "NSDownloadsFolderUsageDescription":"선택한 연구 기록과 백업을 관리합니다.",
     "NSDesktopFolderUsageDescription":"지정한 연구 저장소와 백업 폴더에 접근합니다.",
     "NSLocalNetworkUsageDescription":"선택한 연구 서버와 SSH로 연결합니다."
    }))
    for code in [exe,bundle]:
        subprocess.run(["codesign","--force","--sign","-",str(code)],check=True)
    subprocess.run(["codesign","--verify","--deep","--strict",str(bundle)],check=True)

# These names are what update.go and install.sh download. Do not rename them.
if __name__=="__main__":
    with tempfile.TemporaryDirectory() as td:
        d=Path(td)/"Mac"
        d.mkdir()
        bundle(d)
        subprocess.run(["ditto","-c","-k","--keepParent",str(d/"Dayfolio.app"),str(out/"Dayfolio-mac.zip")],check=True)
        (d/"Applications").symlink_to("/Applications")
        shutil.copy("START.txt",d/"처음 실행 안내.txt")
        subprocess.run(["hdiutil","create","-quiet","-ov","-format","UDZO","-volname","Dayfolio","-srcfolder",str(d),str(out/"Dayfolio-mac.dmg")],check=True)
    build("windows","amd64",out/"Dayfolio-windows.exe")
    for arch in ["amd64","arm64"]:
        build("linux",arch,out/("Dayfolio-linux-"+arch))
    for f in ["dayfolio_remote.py","slack-app.json","START.txt","NETBIRD.txt"]:
        shutil.copy(f,out)
    for f in sorted(out.iterdir()):
        print(f.name,f.stat().st_size)
