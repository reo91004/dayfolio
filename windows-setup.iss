; Per-user installer, built by the release workflow:  iscc /DVersion=1.3.0 windows-setup.iss
; It installs outside Program Files so that the app can update itself without administrator rights.
[Setup]
AppId={{6B0B6C0E-6B0C-4C56-9E0E-0D5A4F0B7C31}
AppName=Dayfolio
AppVersion={#Version}
AppPublisher=Dayfolio
DefaultDirName={localappdata}\Programs\Dayfolio
DisableProgramGroupPage=yes
DisableDirPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
OutputDir=dist
OutputBaseFilename=Dayfolio-windows-setup
UninstallDisplayIcon={app}\Dayfolio.exe
WizardStyle=modern
Compression=lzma2
SolidCompression=yes
CloseApplications=force

[Languages]
Name: "korean"; MessagesFile: "compiler:Languages\Korean.isl"

[Files]
Source: "dist\Dayfolio-windows.exe"; DestDir: "{app}"; DestName: "Dayfolio.exe"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\Dayfolio"; Filename: "{app}\Dayfolio.exe"
Name: "{userdesktop}\Dayfolio"; Filename: "{app}\Dayfolio.exe"; Tasks: desktop

[Tasks]
Name: "desktop"; Description: "바탕 화면에 바로 가기 만들기"

[Run]
Filename: "{app}\Dayfolio.exe"; Description: "Dayfolio 실행"; Flags: nowait postinstall skipifsilent
