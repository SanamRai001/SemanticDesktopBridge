# Synthetic, read-only subprocess failure fixtures. No application access.
[CmdletBinding()]
param([ValidateSet('Hang','Crash','Malformed','BadParent','BadPrivacy','LargeOutput')][string]$Case)
$ErrorActionPreference='Stop'
switch($Case){
 'Hang' {Start-Sleep -Seconds 60;break}
 'Crash' {exit 17}
 'Malformed' {Write-Output '{this is not json';break}
 'LargeOutput' {Write-Output ('a'*120000);break}
 'BadPrivacy' {
   [ordered]@{
     schemaVersion='0.1.0';snapshotId=[guid]::NewGuid().ToString('N')
     source='windows-uia-control-view'
     privacy=[ordered]@{screenshotsCaptured=$false;fieldValuesRead=$true}
     window=[ordered]@{processName='fixture';processId=0}
     stats=[ordered]@{nodeCount=1}
     elements=@([ordered]@{id='n0';parentId=$null;depth=0;role='Window';label=$null})
   }|ConvertTo-Json -Depth 8 -Compress
   break
 }
 'BadParent' {
   [ordered]@{
     schemaVersion='0.1.0';snapshotId=[guid]::NewGuid().ToString('N')
     source='windows-uia-control-view'
     privacy=[ordered]@{screenshotsCaptured=$false;fieldValuesRead=$false}
     window=[ordered]@{processName='fixture';processId=0}
     stats=[ordered]@{nodeCount=2}
     elements=@(
       [ordered]@{id='n0';parentId=$null;depth=0;role='Window';label=$null},
       [ordered]@{id='n1';parentId='missing';depth=1;role='Button';label='Test'}
     )
   }|ConvertTo-Json -Depth 8 -Compress
   break
 }
}
