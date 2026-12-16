[Setup]
AppId=EstacaoRF95Beta0970153
AppName=Estação RF 95 Beta
AppVersion=0.970.153
AppVerName=Estação RF 95 Beta 0.970.153
DefaultDirName={localappdata}\Programs\EstacaoRF95-Beta153
PrivilegesRequired=lowest
ArchitecturesAllowed=x64
DisableProgramGroupPage=yes
AllowNoIcons=yes
UsePreviousAppDir=no
UsePreviousTasks=no
UsePreviousLanguage=no
UsePreviousGroup=no
UsePreviousPrivileges=no
DisableDirPage=no
OutputDir=..\..\..\outputs
OutputBaseFilename=RF95-Beta153-R2-Windows-x64
Compression=lzma2/fast
SolidCompression=no
WizardStyle=modern
SetupLogging=no
[Languages]
Name: pt; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"
Name: en; MessagesFile: "compiler:Default.isl"
[Files]
Source: "public\app\tools\ia46\modelo.gguf"; DestDir: "{app}\app\tools\ia46"; Flags: ignoreversion nocompression
Source: "public\*"; Excludes: "modelo.gguf"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
[Icons]
Name: "{autoprograms}\Estação RF 95 Beta 153"; Filename: "{app}\Abrir-Estacao-RF95.cmd"; WorkingDir: "{app}"
Name: "{autoprograms}\RF 95 Beta 153 - Readme"; Filename: "{app}\LEIA-ME.txt"

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  F: TFindRec;
begin
  Result := '';
  if FindFirst(ExpandConstant('{app}\*'), F) then
    try
      repeat
        if (F.Name <> '.') and (F.Name <> '..') then begin
          Result := 'Escolha uma pasta vazia. Para atualizar a Beta 142 ou 147, use Atualizar-RF95.cmd. / Choose an empty folder. Use Atualizar-RF95.cmd to upgrade from 142 or 147.';
          Break;
        end;
      until not FindNext(F);
    finally
      FindClose(F);
    end;
end;

