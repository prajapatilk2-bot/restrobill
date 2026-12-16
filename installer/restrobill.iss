; RestroBill one-click installer (Inno Setup 6).  Built by installer/build-windows.mjs:
;   ISCC /DAppVersion=1.2.3 /DStageDir=<staging folder> /DOutDir=<output folder> installer\restrobill.iss
;
; Program files  -> C:\Program Files\RestroBill        (replaced on every update)
; ALL data       -> C:\ProgramData\RestroBill          (.env secrets, database, logs, backups – never touched by update/uninstall)

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef StageDir
  #error StageDir is required
#endif
#ifndef OutDir
  #define OutDir "."
#endif

[Setup]
AppId={{6B2D8E54-3F1A-4C7E-9A52-0C5D7E1B2A44}
AppName=RestroBill
AppVersion={#AppVersion}
AppVerName=RestroBill {#AppVersion}
AppPublisher=RestroBill
DefaultDirName={autopf}\RestroBill
DefaultGroupName=RestroBill
; one page with one button: Install
DisableWelcomePage=yes
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=no
; asks for administrator permission by itself (UAC)
PrivilegesRequired=admin
ArchitecturesAllowed=x64
ArchitecturesInstallIn64BitMode=x64
; Windows 10 version 1809 or newer, and Windows 11
MinVersion=10.0.17763
OutputDir={#OutDir}
OutputBaseFilename=RestroBill-Setup
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
SetupLogging=yes
CloseApplications=no
RestartApplications=no
UninstallDisplayName=RestroBill
UninstallDisplayIcon={app}\RestroBill.exe
#ifdef Sign
SignTool=signtool
SignedUninstaller=yes
#endif

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
ReadyLabel1=Setup is ready to install RestroBill on this computer.
ReadyLabel2a=Press Install. It takes about a minute. Nothing else needs to be installed or typed.
WinVersionTooLowError=RestroBill needs Windows 10 (version 1809 or newer) or Windows 11, 64-bit.

[Files]
Source: "{#StageDir}\node\*"; DestDir: "{app}\node"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StageDir}\app\*"; DestDir: "{app}\app"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StageDir}\tools\*"; DestDir: "{app}\tools"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StageDir}\RestroBill.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageDir}\RestroBillDoctor.exe"; DestDir: "{app}"; Flags: ignoreversion

[InstallDelete]
; a new version replaces the whole program folder (no mixed old/new files). DATA lives elsewhere and is never touched.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\app.prev"
Type: filesandordirs; Name: "{app}\app.failed"
Type: filesandordirs; Name: "{app}\app.new"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\app.prev"
Type: filesandordirs; Name: "{app}\app.failed"
Type: filesandordirs; Name: "{app}\app.new"

[Icons]
Name: "{autodesktop}\RestroBill Admin"; Filename: "{app}\RestroBill.exe"; Parameters: "admin"; Comment: "Open RestroBill Admin"
Name: "{autodesktop}\RestroBill POS (Cashier)"; Filename: "{app}\RestroBill.exe"; Parameters: "pos"; Comment: "Open the cashier screen"
Name: "{autodesktop}\RestroBill Kitchen - Waiter link"; Filename: "{app}\RestroBill.exe"; Parameters: "share"; Comment: "Show the staff link and QR code"
Name: "{autodesktop}\RestroBill Doctor"; Filename: "{app}\RestroBillDoctor.exe"; Comment: "Check that RestroBill is healthy"
Name: "{group}\RestroBill Admin"; Filename: "{app}\RestroBill.exe"; Parameters: "admin"
Name: "{group}\RestroBill POS (Cashier)"; Filename: "{app}\RestroBill.exe"; Parameters: "pos"
Name: "{group}\RestroBill Kitchen - Waiter link"; Filename: "{app}\RestroBill.exe"; Parameters: "share"
Name: "{group}\RestroBill Doctor"; Filename: "{app}\RestroBillDoctor.exe"
Name: "{group}\Uninstall RestroBill"; Filename: "{uninstallexe}"

[Run]
; create the secret keys, install + start the Windows service, open the firewall for the local network only
Filename: "{app}\node\node.exe"; Parameters: """{app}\app\apps\server\dist\installer\cli.js"" install --app ""{app}"" --data ""{commonappdata}\RestroBill"""; Flags: runhidden waituntilterminated; StatusMsg: "Starting RestroBill…"
; after the install: open the first-run wizard
Filename: "{app}\RestroBill.exe"; Parameters: "welcome"; Description: "Open the RestroBill setup now"; Flags: nowait postinstall skipifsilent runasoriginaluser

[Code]
var
  DeleteData: Boolean;

function InitializeSetup(): Boolean;
begin
  Result := True;
  if not IsWin64 then
  begin
    MsgBox('RestroBill needs a 64-bit Windows 10 or Windows 11 computer.', mbError, MB_OK);
    Result := False;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  rc: Integer;
begin
  { an update over an existing install: stop the old service first (net stop waits until it has stopped) }
  Exec(ExpandConstant('{sys}\net.exe'), 'stop RestroBill', '', SW_HIDE, ewWaitUntilTerminated, rc);
  Result := '';
end;

function ParamPresent(const Name: String): Boolean;
var
  i: Integer;
begin
  Result := False;
  for i := 1 to ParamCount do
    if CompareText(ParamStr(i), Name) = 0 then Result := True;
end;

function InitializeUninstall(): Boolean;
begin
  Result := True;
  if UninstallSilent then
    DeleteData := ParamPresent('/DELETEDATA')
  else
    DeleteData := MsgBox('RestroBill will be removed from this computer.' + #13#10#13#10 +
      'Your restaurant data (menu, bills, settings, backups) is KEPT unless you choose Yes below.' + #13#10#13#10 +
      'Also delete my data?', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  rc: Integer;
  Args: String;
begin
  if CurUninstallStep = usUninstall then
  begin
    Args := '"' + ExpandConstant('{app}\app\apps\server\dist\installer\cli.js') + '" uninstall --app "' + ExpandConstant('{app}') +
            '" --data "' + ExpandConstant('{commonappdata}\RestroBill') + '"';
    if DeleteData then Args := Args + ' --delete-data';
    Exec(ExpandConstant('{app}\node\node.exe'), Args, '', SW_HIDE, ewWaitUntilTerminated, rc);
  end;
end;
