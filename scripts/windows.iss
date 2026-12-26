; Programma di installazione per Windows. Lo usa scripts/pacchetto.js.
; Stessa cartella di scripts/install.js; non chiede la password di amministratore. I dati stanno altrove e non si toccano.
[Setup]
AppId={{7E1B6C0D-3A54-4C1E-9B7F-5D2A8E60F1C3}
AppName=Alfred
AppVersion={#Versione}
DefaultDirName={localappdata}\Programs\Alfred
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
SetupIconFile=..\src\icon.ico
UninstallDisplayIcon={app}\resources\app\src\icon.ico
OutputDir=..\out
OutputBaseFilename=Alfred-Windows
SolidCompression=yes
WizardStyle=modern
CloseApplications=no

[Languages]
Name: "it"; MessagesFile: "compiler:Languages\Italian.isl"

; Un file tolto dalla versione nuova non deve restare.
[InstallDelete]
Type: filesandordirs; Name: "{app}\resources\app"

[Files]
Source: "..\out\windows\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{userdesktop}\Alfred"; Filename: "{app}\Alfred.exe"; IconFilename: "{app}\resources\app\src\icon.ico"
Name: "{userprograms}\Alfred"; Filename: "{app}\Alfred.exe"; IconFilename: "{app}\resources\app\src\icon.ico"

[Run]
Filename: "{app}\Alfred.exe"; Description: "Apri Alfred"; Flags: nowait postinstall skipifsilent

; La chiusura standard di Inno Setup non funziona con Alfred: qui gli si chiede di chiudersi, senza forzarlo,
; perche' prima salva i dati e invia le ultime modifiche.
[Code]
function IsOpen: Boolean;
var
  Stream: TFileStream;
begin
  Result := False;
  if FileExists(ExpandConstant('{app}\Alfred.exe')) then
    try
      Stream := TFileStream.Create(ExpandConstant('{app}\Alfred.exe'), fmOpenReadWrite or fmShareExclusive);
      Stream.Free;
    except
      Result := True;
    end;
end;

function Closed: Boolean;
var
  I, Code: Integer;
begin
  if IsOpen then Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM Alfred.exe', '', SW_HIDE, ewWaitUntilTerminated, Code);
  for I := 1 to 60 do if IsOpen then Sleep(250);
  Result := not IsOpen;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  if not Closed then Result := 'Alfred non si chiude. Chiudilo e riprova.';
end;

function InitializeUninstall: Boolean;
begin
  Result := Closed;
  if not Result then SuppressibleMsgBox('Alfred non si chiude. Chiudilo e riprova.', mbError, MB_OK, IDOK);
end;
