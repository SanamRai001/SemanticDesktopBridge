# Maple optional per-session tool environment. Dot-source in the current PowerShell session:
# . .\scripts\use-maple-tools.ps1
# Does NOT modify machine/user PATH, profile, registry or installed applications.
# The child scriptblock avoids leaking private variables into the calling scope.
& {
 $ErrorActionPreference='Stop'
 $toolRoot=Join-Path $env:LOCALAPPDATA 'Maple\tools'
 $required=@(
  @{name='rg';folder='ripgrep\v15.2.0';binary='rg.exe'},
  @{name='fd';folder='fd\v10.5.0';binary='fd.exe'},
  @{name='jq';folder='jq\v1.8.2';binary='jq.exe'}
 )
 foreach($item in $required){
  $dir=Join-Path $toolRoot $item.folder
  if(-not(Test-Path -LiteralPath (Join-Path $dir $item.binary) -PathType Leaf)){
   throw "Missing Maple tool $($item.name); install it explicitly before use"
  }
  if(($env:PATH -split ';') -notcontains $dir){$env:PATH=$dir+';'+$env:PATH}
 }
}
