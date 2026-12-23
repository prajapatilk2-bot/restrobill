<#
 CI test of the real Windows installer on a clean windows-latest runner. Every step prints PASSED or stops with FAILED.
 Covers: silent install, busy port, service + auto start + firewall + shortcuts, HTTP 200 on /admin, first-run wizard page,
 secret created, Doctor report, upgrade keeps data and secret, signed update, tampered update refused,
 broken update rolled back, uninstall keeps data, re-install finds the data, uninstall with "delete my data".
#>
param(
  [Parameter(Mandatory)] [string] $SetupV1,
  [Parameter(Mandatory)] [string] $SetupV2,
  [Parameter(Mandatory)] [string] $UpdatesDir,
  [string] $Report = 'installer-test-report.txt'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$prog = 'C:\Program Files\RestroBill'
$data = 'C:\ProgramData\RestroBill'
$node = "$prog\node\node.exe"
$cli  = "$prog\app\apps\server\dist\installer\cli.js"
$lines = New-Object System.Collections.Generic.List[string]

function Pass($msg) { Write-Host "PASSED: $msg"; $script:lines.Add("PASSED: $msg") }
function Dump-Diagnostics {
  Write-Host "`n----- DIAGNOSTICS -----"
  foreach ($f in "$data\install-result.json", "$data\config.json") { if (Test-Path $f) { Write-Host "# $f"; Get-Content $f -Raw | Write-Host } }
  foreach ($f in 'restrobill-error.log', 'restrobill.log') { $p = "$data\logs\$f"; if (Test-Path $p) { Write-Host "# $p (last 60 lines)"; Get-Content $p -Tail 60 | Write-Host } else { Write-Host "# (no $p)" } }
  Write-Host '# sc query'; & sc.exe query RestroBill 2>&1 | Write-Host
  Write-Host '# sc qc'; & sc.exe qc RestroBill 2>&1 | Write-Host
  if (Test-Path "$prog\tools\nssm.exe") { Write-Host '# nssm dump'; foreach ($k in 'Application', 'AppParameters', 'AppDirectory', 'AppEnvironmentExtra', 'AppStdout') { Write-Host "$k = $(& "$prog\tools\nssm.exe" get RestroBill $k 2>&1)" } }
  Write-Host '# listening ports'; (Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -ge 3000 -and $_.LocalPort -le 3040 } | Select-Object LocalPort, OwningProcess | Out-String) | Write-Host
  Write-Host '# data folder'; Get-ChildItem $data -Force -ErrorAction SilentlyContinue | Select-Object Name, Length | Out-String | Write-Host
  Write-Host '# program folder'; Get-ChildItem $prog -ErrorAction SilentlyContinue | Select-Object Name | Out-String | Write-Host
  Write-Host '# try to start the server by hand for 8 seconds'
  if (Test-Path $node) { $env:DATA_DIR = $data; $env:RESTROBILL_INSTALLED = '1'; $pr = Start-Process -FilePath $node -ArgumentList "`"$prog\app\apps\server\dist\main.js`"" -RedirectStandardOutput "$env:RUNNER_TEMP\hand.out" -RedirectStandardError "$env:RUNNER_TEMP\hand.err" -PassThru -WindowStyle Hidden; Start-Sleep 8; Get-Content "$env:RUNNER_TEMP\hand.out", "$env:RUNNER_TEMP\hand.err" -Tail 40 -ErrorAction SilentlyContinue | Write-Host; Stop-Process -Id $pr.Id -Force -ErrorAction SilentlyContinue }
  Write-Host "----- END DIAGNOSTICS -----`n"
}
function Assert($cond, $msg) { if (-not $cond) { $script:lines.Add("FAILED: $msg"); $script:lines | Set-Content $Report; Dump-Diagnostics; throw "FAILED: $msg" } else { Pass $msg } }
function Section($t) { Write-Host "`n=== $t ==="; $script:lines.Add("`n=== $t ===") }

function Get-Port { (Get-Content "$data\config.json" -Raw | ConvertFrom-Json).port }
function Wait-Until([scriptblock]$cond, [int]$seconds, [string]$what) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) { try { if (& $cond) { return $true } } catch { } ; Start-Sleep -Seconds 2 }
  throw "Timed out waiting for: $what"
}
# The updater writes update-result.json a moment AFTER the new version starts
# answering, so always wait for the file that names the version we expect.
function Wait-UpdateResult([string]$toVersion, [int]$seconds, [string]$what) {
  $file = "$data\updates\update-result.json"
  Wait-Until {
    (Test-Path $file) -and ((Get-Content $file -Raw | ConvertFrom-Json).to -eq $toVersion)
  } $seconds $what
  Get-Content $file -Raw | ConvertFrom-Json
}
function Api($method, $path, $body = $null, $token = $null) {
  $h = @{}; if ($token) { $h['Authorization'] = "Bearer $token" }
  $args = @{ Method = $method; Uri = "http://127.0.0.1:$(Get-Port)$path"; Headers = $h; TimeoutSec = 30; UseBasicParsing = $true }
  if ($null -ne $body) { $args['Body'] = ($body | ConvertTo-Json -Compress); $args['ContentType'] = 'application/json' }
  Invoke-RestMethod @args
}
function Http-Code($path) {
  try { (Invoke-WebRequest -Uri "http://127.0.0.1:$(Get-Port)$path" -UseBasicParsing -TimeoutSec 20).StatusCode } catch { if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 } }
}
function Login($pin) {
  $users = Api GET '/api/auth/users'
  $admin = $users | Where-Object { $_.role -eq 'admin' } | Select-Object -First 1
  (Api POST '/api/auth/login' @{ userId = $admin.id; pin = $pin }).token
}
function Silent-Install($exe, $log) {
  $p = Start-Process -FilePath $exe -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', "/LOG=$log" -Wait -PassThru
  Assert ($p.ExitCode -eq 0) "installer finished with exit code 0 ($([IO.Path]::GetFileName($exe)))"
}
function Silent-Uninstall($extra = @()) {
  $p = Start-Process -FilePath "$prog\unins000.exe" -ArgumentList (@('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART') + $extra) -Wait -PassThru
  Assert ($p.ExitCode -eq 0) 'uninstaller finished with exit code 0'
}
function Start-Server($dir, $port) {
  Start-Process -FilePath node -ArgumentList "installer/ci/serve.mjs", "`"$dir`"", $port -WindowStyle Hidden -PassThru
}

# ───────────────────────── 1. install with port 3000 busy ─────────────────────────
Section '1. Silent install (port 3000 is busy on purpose)'
$busy = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Any, 3000); $busy.Start()
Silent-Install $SetupV1 "$env:RUNNER_TEMP\setup-v1.log"
$busy.Stop()
Assert (Test-Path $node) 'bundled Node is installed under Program Files'
Assert (Test-Path "$prog\RestroBill.exe") 'launcher is installed'
$svc = Get-Service RestroBill -ErrorAction Stop
Assert ($svc.Status -eq 'Running') 'Windows service RestroBill is running'
Assert ((Get-CimInstance Win32_Service -Filter "Name='RestroBill'").StartMode -eq 'Auto') 'service starts automatically at boot'
$port = Get-Port
Assert ($port -ne 3000) "port 3000 was busy, so RestroBill chose port $port by itself"
Assert ((Http-Code '/admin') -eq 200) 'HTTP 200 on /admin'
Assert ((Http-Code '/admin/welcome') -eq 200) 'first-run wizard page /admin/welcome is reachable'
Assert ((Http-Code '/api/status') -eq 200) 'HTTP 200 on /api/status'
$info = Api GET '/api/setup/info'
Assert ($info.needsSetup -eq $true -and $info.version -eq '1.0.0') 'setup info: version 1.0.0, first-run wizard is needed (default PIN still in place)'

Section '2. Data, secrets, firewall, shortcuts'
Assert (Test-Path "$data\restrobill.db") 'database is in C:\ProgramData\RestroBill'
Assert (-not (Test-Path "$prog\restrobill.db")) 'no data is stored in Program Files'
$envText = Get-Content "$data\.env" -Raw
$secret1 = ([regex]::Match($envText, 'JWT_SECRET=(\S+)')).Groups[1].Value
Assert ($secret1.Length -ge 64 -and $secret1 -ne 'restrobill-secret-change-in-prod') 'a random secret was created on first install'
$rule = Get-NetFirewallRule -DisplayName 'RestroBill (local network)' -ErrorAction SilentlyContinue
Assert ($null -ne $rule -and $rule.Enabled -eq 'True') 'firewall rule exists'
Assert (((Get-NetFirewallAddressFilter -AssociatedNetFirewallRule $rule).RemoteAddress) -eq 'LocalSubnet') 'firewall rule allows the local network only'
foreach ($n in 'RestroBill Admin', 'RestroBill POS (Cashier)', 'RestroBill Kitchen - Waiter link', 'RestroBill Doctor') {
  Assert (Test-Path "C:\Users\Public\Desktop\$n.lnk") "desktop shortcut: $n"
}
Assert (Test-Path 'C:\ProgramData\Microsoft\Windows\Start Menu\Programs\RestroBill\RestroBill Doctor.lnk') 'Start-menu shortcut: RestroBill Doctor'

Section '3. Working data (what an upgrade must keep)'
$tok = Login '0000'
Api POST '/api/menu/categories' @{ name = 'Keep Me' } $tok | Out-Null
$me = Api GET '/api/auth/me' $null $tok
Api PATCH '/api/auth/me/pin' @{ newPin = '482115' } $tok | Out-Null
$tok = Login '482115'
Assert (((Api GET '/api/menu/categories' $null $tok) | Where-Object { $_.name -eq 'Keep Me' })) 'created a menu category and changed the admin PIN'
$info = Api GET '/api/setup/info'
Assert ($info.needsSetup -eq $false) 'setup info says the wizard is finished after the PIN change'

Section '4. RestroBill Doctor'
$out = & $node $cli doctor --app $prog --data $data --report 2>&1 | Out-String
Assert ($LASTEXITCODE -eq 0) 'Doctor finds no red problems'
Assert (Test-Path "$data\RestroBill-Doctor-Report.txt") 'Doctor wrote a plain text report'
Assert ((Get-Content "$data\RestroBill-Doctor-Report.txt" -Raw) -match 'RestroBill service: The service is running') 'report says the service is running'
$ui = Start-Process -FilePath $node -ArgumentList "`"$cli`"", 'doctor-ui', '--app', "`"$prog`"", '--data', "`"$data`"" -RedirectStandardOutput "$env:RUNNER_TEMP\doctor-ui.out" -WindowStyle Hidden -PassThru
Wait-Until { (Get-Content "$env:RUNNER_TEMP\doctor-ui.out" -Raw) -match '"url"' } 30 'Doctor window server'
$durl = ((Get-Content "$env:RUNNER_TEMP\doctor-ui.out" -Raw) | Select-String '"url":"([^"]+)"').Matches[0].Groups[1].Value
Assert ((Invoke-WebRequest $durl -UseBasicParsing).Content -match 'RestroBill Doctor') 'Doctor window page opens'
$checks = Invoke-RestMethod ($durl -replace '/\?k=', '/api/checks?k=')
Assert ($checks.results.Count -eq 7) 'Doctor shows 7 checks (service, port, database, disk, printer, cloud, WhatsApp)'
Stop-Process -Id $ui.Id -Force -ErrorAction SilentlyContinue

Section '5. Back up now'
Api POST '/api/system/backups' @{} $tok | Out-Null
Assert ((Get-ChildItem "$data\backups" -Filter 'restrobill-*.db').Count -ge 1) 'a backup file is in C:\ProgramData\RestroBill\backups'

# ───────────────────────── 6. upgrade over the old version ─────────────────────────
Section '6. Upgrade: install version 1.0.1 over 1.0.0'
Silent-Install $SetupV2 "$env:RUNNER_TEMP\setup-v2.log"
Wait-Until { (Get-Service RestroBill).Status -eq 'Running' -and (Http-Code '/api/status') -eq 200 } 120 'service after upgrade'
Assert ((Api GET '/api/setup/info').version -eq '1.0.1') 'version is now 1.0.1'
$tok = Login '482115'
Assert (((Api GET '/api/menu/categories' $null $tok) | Where-Object { $_.name -eq 'Keep Me' })) 'upgrade kept the data (menu category and the new PIN)'
$secret2 = ([regex]::Match((Get-Content "$data\.env" -Raw), 'JWT_SECRET=(\S+)')).Groups[1].Value
Assert ($secret2 -eq $secret1) 'upgrade kept the same secret'
Assert ((Get-Port) -eq $port) 'upgrade kept the same port'

# ───────────────────────── 7. updates from inside the app ─────────────────────────
Section '7. Update now (signed) / tampered update refused / broken update rolled back'
$web = Start-Server $UpdatesDir 8099
Start-Sleep -Seconds 2
try {
  # 7a. tampered manifest
  Api PUT '/api/system/update/settings' @{ manifestUrl = 'http://127.0.0.1:8099/tampered/manifest.json' } $tok | Out-Null
  $st = Api POST '/api/system/update/check' @{} $tok
  Assert ($null -eq $st.available) 'a tampered update is NOT offered'
  Assert ($st.lastCheckError -match 'not signed correctly') 'the owner is told it was not signed correctly'

  # 7b. good update
  Api PUT '/api/system/update/settings' @{ manifestUrl = 'http://127.0.0.1:8099/good/manifest.json' } $tok | Out-Null
  $st = Api POST '/api/system/update/check' @{} $tok
  Assert ($st.available.version -eq '1.0.2') 'a correctly signed update 1.0.2 is offered'
  Api POST '/api/system/update/apply' @{} $tok | Out-Null
  Wait-Until { (Api GET '/api/setup/info').version -eq '1.0.2' } 400 'version 1.0.2 after "Update now"'
  Pass 'Update now installed version 1.0.2 by itself'
  $tok = Login '482115'
  Assert (((Api GET '/api/menu/categories' $null $tok) | Where-Object { $_.name -eq 'Keep Me' })) 'data is intact after the update'
  $res = Wait-UpdateResult '1.0.2' 120 'the updater to write its result file for 1.0.2'
  Assert ($res.ok -eq $true) 'update result file says ok'
  Assert ((Get-ChildItem "$data\backups" -Directory -Filter 'pre-update-*').Count -ge 1) 'the data was backed up before the update'

  # 7c. broken update → rollback
  Api PUT '/api/system/update/settings' @{ manifestUrl = 'http://127.0.0.1:8099/bad/manifest.json' } $tok | Out-Null
  $st = Api POST '/api/system/update/check' @{} $tok
  Assert ($st.available.version -eq '1.0.3') 'the broken update 1.0.3 is correctly signed, so it is offered'
  Api POST '/api/system/update/apply' @{} $tok | Out-Null
  $res = Wait-UpdateResult '1.0.3' 600 'the rollback to finish'
  Assert ($res.ok -eq $false -and $res.rolledBack -eq $true) 'the broken update was rolled back by itself'
  Wait-Until { (Get-Service RestroBill).Status -eq 'Running' -and (Http-Code '/api/status') -eq 200 } 180 'old version running again'
  Assert ((Api GET '/api/setup/info').version -eq '1.0.2') 'RestroBill is back on 1.0.2 and answering'
  $tok = Login '482115'
  Assert (((Api GET '/api/menu/categories' $null $tok) | Where-Object { $_.name -eq 'Keep Me' })) 'data is intact after the rollback'
  $up = Api GET '/api/system/update' $null $tok
  Assert ($up.lastResult.rolledBack -eq $true) 'Admin → System shows that the update was rolled back'
} finally {
  Stop-Process -Id $web.Id -Force -ErrorAction SilentlyContinue
}

# ───────────────────────── 8. uninstall keeps data ─────────────────────────
Section '8. Uninstall keeps the data; re-install finds it; uninstall with "delete my data"'
Silent-Uninstall
Assert (-not (Test-Path "$prog\node\node.exe")) 'program files are removed'
Assert (-not (Get-Service RestroBill -ErrorAction SilentlyContinue)) 'Windows service is removed'
Assert (-not (Get-NetFirewallRule -DisplayName 'RestroBill (local network)' -ErrorAction SilentlyContinue)) 'firewall rule is removed'
Assert (-not (Test-Path 'C:\Users\Public\Desktop\RestroBill Admin.lnk')) 'desktop shortcuts are removed'
Assert (Test-Path "$data\restrobill.db") 'uninstall KEPT the data (database)'
Assert (Test-Path "$data\.env") 'uninstall KEPT the secrets file'
Silent-Install $SetupV2 "$env:RUNNER_TEMP\setup-v2b.log"
Wait-Until { (Get-Service RestroBill).Status -eq 'Running' -and (Http-Code '/api/status') -eq 200 } 120 'service after re-install'
$tok = Login '482115'
Assert (((Api GET '/api/menu/categories' $null $tok) | Where-Object { $_.name -eq 'Keep Me' })) 'a re-install found the old data again'
Silent-Uninstall @('/DELETEDATA')
Assert (-not (Test-Path $data)) 'uninstall with /DELETEDATA removed the data too'

$lines | Set-Content $Report
Write-Host "`nALL INSTALLER CHECKS PASSED ($($lines.Where({ $_ -like 'PASSED*' }).Count) checks). Report: $Report"
