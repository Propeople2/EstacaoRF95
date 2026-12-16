[CmdletBinding()]
param(
  [ValidateSet('Atualizar','Verificar','Backup','Restaurar')][string]$Acao='Verificar',
  [string]$Origem,
  [string]$Destino
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$expected='60154562115ed24d425ef1fb2d00c68faedbadeb8a6841d0a84df40cadf40ecf'
function Test-RadioPath([string]$Rel){
  if(!$Rel -or $Rel -match '(^/|\\|:|(^|/)\.{1,2}(/|$)|[ .](/|$)|//)'){throw "Caminho inválido $Rel"}
}
function Get-RadioIndex([string]$Root,[string]$Prefix=''){
  foreach($child in [IO.DirectoryInfo]::new($Root).EnumerateFileSystemInfos()){
    if($child.Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Link não aceito $($child.FullName)"}
    $rel=$Prefix+$child.Name
    Test-RadioPath $rel
    if($child -is [IO.DirectoryInfo]){Get-RadioIndex $child.FullName ($rel+'/')}
    else{$rel}
  }
}
function Get-RadioHash([string]$Path){
  if(![IO.File]::Exists($Path)){throw "Arquivo ausente $Path"}
  $stream=[IO.File]::OpenRead($Path)
  $sha=[Security.Cryptography.SHA256]::Create()
  try{[BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','').ToLowerInvariant()}
  finally{$sha.Dispose();$stream.Dispose()}
}
function Read-RadioManifest([string]$File,[string]$Digest){
  if($Digest -notmatch '^[0-9a-f]{64}$' -or (Get-RadioHash $File) -ne $Digest){throw "Manifesto divergente $File"}
  $map=@{}
  foreach($row in ([IO.File]::ReadAllText($File)|ConvertFrom-Json)){
    Test-RadioPath $row.path
    if($row.hash -notmatch '^[0-9a-f]{64}$' -or $map.ContainsKey($row.path)){throw 'Entrada inválida ou duplicada.'}
    $map[$row.path]=$row.hash
  }
  if(!$map.ContainsKey('app/EstacaoRF95.dll')){throw 'Manifesto incompleto.'}
  return $map
}
function Assert-RadioFile([string]$Root,[string]$Name,[string]$ExpectedHash){
  if((Get-RadioHash (Join-Path $Root $Name)) -ne $ExpectedHash){throw "Falha de integridade em $Name"}
}
if(!$Origem){
  if($Acao -in 'Verificar','Backup'){$Origem=$PSScriptRoot}
  else{$Origem=(Read-Host 'Cole o caminho da pasta de origem').Trim().Trim('"')}
}
if(!$Origem){throw 'Escolha a pasta de origem.'}
$src=(Get-Item -LiteralPath $Origem -Force)
if(!$src.PSIsContainer -or ($src.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Selecione uma pasta local sem links.'}
$root=$src.FullName
$manifest='Integridade-RF95.json'
$manager='Gerenciar-RF95.ps1'
$payload=Join-Path $PSScriptRoot 'Conteudo'
$stamp=Get-Date -Format 'yyyyMMdd-HHmmss'
if($Acao -eq 'Restaurar'){
  $checksum=[IO.File]::ReadAllText((Join-Path $root 'backup.sha256')).Trim()
  $map=Read-RadioManifest (Join-Path $root 'backup.json') $checksum
  if(!$map.ContainsKey('runtime/dotnet.exe')){throw 'Backup incompleto.'}
  $root=Join-Path $root 'EstacaoRF95'
  if((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Backup com link.'}
}
if(!(Test-Path -LiteralPath (Join-Path $root 'app/EstacaoRF95.dll')) -or !(Test-Path -LiteralPath (Join-Path $root 'runtime/dotnet.exe'))){throw 'Escolha a pasta que contém app e runtime.'}
$names=@(Get-RadioIndex $root)
if($Acao -eq 'Verificar'){
  $map=Read-RadioManifest (Join-Path $root $manifest) $expected
  foreach($key in $map.Keys){Assert-RadioFile $root $key $map[$key]}
  Write-Output "Integridade conferida em $($map.Count) arquivos do programa."
  return
}
if($Acao -eq 'Atualizar'){
  $sourceHash=Get-RadioHash (Join-Path $root $manifest)
  if($sourceHash -notin '7d3018487bef6d732bbfd16affdcff4c68b0d8ab3a579fd6a88c535abceea784','fa5d7b41cc45a7cdb931356ec041546f79a17a443343977be4cd19f78804285c'){throw 'Use uma cópia pública original da Beta 142 ou 147.'}
  $old=Read-RadioManifest (Join-Path $root $manifest) $sourceHash
  foreach($key in $old.Keys){Assert-RadioFile $root $key $old[$key]}
  $map=Read-RadioManifest (Join-Path $payload $manifest) $expected
  foreach($key in $map.Keys){
    if(!$old.ContainsKey($key) -and $names -contains $key){throw "Conflito de arquivo na origem $key"}
  }
  $overlay=@{}
  foreach($key in Get-RadioIndex $payload){
    if($key -eq $manifest){continue}
    if(!$map.ContainsKey($key)){throw "Arquivo inesperado $key"}
    Assert-RadioFile $payload $key $map[$key]
    $overlay[$key]=$true
  }
  foreach($key in $map.Keys){if(!$overlay.ContainsKey($key)){Assert-RadioFile $root $key $map[$key]}}
}
if($Acao -eq 'Restaurar' -and $names.Count -ne $map.Count){throw 'Lista do backup divergente.'}
if(!$Destino){$Destino=Join-Path $src.Parent.FullName "RF95-$Acao-$stamp"}
$target=[IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destino))
foreach($folder in $src,[IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName($target))){
  while($null -ne $folder){
    if(!$folder.Exists -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw "Diretório ausente ou link no caminho $folder"}
    $folder=$folder.Parent
  }
}
if((Test-Path -LiteralPath $target) -or $target.StartsWith($src.FullName.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Escolha uma pasta nova fora da origem.'}
if(![IO.Directory]::Exists([IO.Path]::GetDirectoryName($target))){throw 'A pasta pai do destino deve existir.'}
$final=$target
$target=$target+'.partial-'+[guid]::NewGuid().ToString('N')
$null=New-Item -ItemType Directory -Path $target -ErrorAction Stop
$out=Join-Path $target 'EstacaoRF95'
$records=[Collections.Generic.List[object]]::new()
function Copy-RadioFile([string]$From,[string]$Rel){
  $to=Join-Path $out $Rel
  [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to))
  [IO.File]::Copy((Join-Path $From $Rel),$to,$false)
}
foreach($name in $names){
  if($Acao -ne 'Restaurar' -and $name -match '^unins[0-9]{3}\.(exe|dat|msg)$'){continue}
  if($Acao -eq 'Atualizar' -and ($overlay.ContainsKey($name) -or $name -in $manifest,$manager)){continue}
  if($Acao -eq 'Restaurar' -and !$map.ContainsKey($name)){throw "Arquivo inesperado $name"}
  Copy-RadioFile $root $name
  $hash=if($Acao -eq 'Restaurar'){$map[$name]}else{Get-RadioHash (Join-Path $root $name)}
  Assert-RadioFile $out $name $hash
  $records.Add([pscustomobject]@{path=$name;hash=$hash})
}
if($Acao -eq 'Atualizar'){
  foreach($name in $overlay.Keys){Copy-RadioFile $payload $name}
  Copy-RadioFile $payload $manifest
  Assert-RadioFile $out $manifest $expected
  [IO.File]::Copy($PSCommandPath,(Join-Path $out $manager),$false)
  foreach($key in $map.Keys){Assert-RadioFile $out $key $map[$key]}
}
if($Acao -in "Backup","Atualizar"){
  if(@(Get-RadioIndex $root).Count -ne $names.Count){throw 'Conteúdo alterado durante a cópia.'}
  foreach($record in $records){Assert-RadioFile $root $record.path $record.hash}
}
if($Acao -eq "Backup"){
  $backup=Join-Path $target 'backup.json'
  [IO.File]::WriteAllText($backup,($records|ConvertTo-Json -Depth 3 -Compress))
  [IO.File]::WriteAllText((Join-Path $target 'backup.sha256'),(Get-RadioHash $backup))
}
[IO.Directory]::Move($target,$final)
$out=Join-Path $final 'EstacaoRF95'
Write-Output "Concluído. Origem preservada. Cópia verificada em $out"

