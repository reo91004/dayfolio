; Per-user installer, built by the release workflow:  iscc /DVersion=1.5.0 packaging\windows-setup.iss
; It installs outside Program Files so that the app can update itself without administrator rights.
[Setup]
SourceDir=..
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
; An open window is closed by its user, so that nothing typed is lost. Force then only ends the
; helper that Claude Code or Codex keeps running.
AppMutex=Dayfolio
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

[Code]
// The window needs the WebView2 runtime. Windows 11 has it, some Windows 10 computers do not.
function HasRuntimeAt(Root: Integer; Path: String): Boolean;
var
  Version: String;
begin
  Result := RegQueryStringValue(Root, Path + '\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version)
    and (Version <> '') and (Version <> '0.0.0.0');
end;

function HasRuntime: Boolean;
begin
  Result := HasRuntimeAt(HKLM32, 'SOFTWARE\Microsoft\EdgeUpdate\Clients')
    or HasRuntimeAt(HKCU, 'Software\Microsoft\EdgeUpdate\Clients');
end;

// A failed download does not stop the installation: the app says what is missing when it starts.
procedure CurStepChanged(CurStep: TSetupStep);
var
  Code: Integer;
begin
  if (CurStep = ssPostInstall) and not HasRuntime then
  begin
    WizardForm.StatusLabel.Caption := 'Microsoft Edge WebView2 런타임을 설치하고 있습니다.';
    try
      DownloadTemporaryFile('https://go.microsoft.com/fwlink/p/?LinkId=2124703', 'WebView2Setup.exe', '', nil);
      Exec(ExpandConstant('{tmp}\WebView2Setup.exe'), '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, Code);
    except
      Log(GetExceptionMessage);
    end;
  end;
end;
