param([Parameter(Mandatory)][ValidateSet('install', 'start', 'stop', 'restart', 'status', 'uninstall')][string]$Action)
$ErrorActionPreference = 'Stop'
$name = 'Discord Assistant'
$repo = Split-Path $PSScriptRoot -Parent
$main = Join-Path $repo 'src\main.ts'
$launcher = Join-Path $PSScriptRoot 'run-hidden.vbs'

function Get-Bot { Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like "*`"$main`"*" } }

function Stop-Bot {
  if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $name }
  Get-CimInstance Win32_Process -Filter "Name = 'wscript.exe'" | Where-Object { $_.CommandLine -like "*`"$launcher`"*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Get-Bot | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
}

function Start-Bot {
  if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { Start-ScheduledTask -TaskName $name }
  elseif (-not (Get-Bot)) {
    $node = (Get-Command node.exe).Source
    $wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
    $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
      CommandLine               = "`"$wscript`" //B //NoLogo `"$launcher`" `"$node`" `"$main`""
      CurrentDirectory          = $repo
      ProcessStartupInformation = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
    }
    if ($created.ReturnValue -ne 0) { throw "Windows couldn't start the bot (code $($created.ReturnValue))." }
  }
  Start-Sleep -Seconds 4
}

function Show-Status {
  $task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  $bot = Get-Bot
  Write-Output "task: $(if ($task) { $task.State } else { 'not installed' })"
  Write-Output "bot: $(if ($bot) { "running (pid $($bot.ProcessId -join ', '))" } else { 'not running' })"
  $log = Join-Path $repo 'data\assistant.log'
  if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 5 }
}

switch ($Action) {
  'install' {
    $node = (Get-Command node.exe).Source
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $task = @{
      TaskName  = $name
      Action    = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\wscript.exe') -Argument "//B //NoLogo `"$launcher`" `"$node`" `"$main`"" -WorkingDirectory $repo
      Trigger   = New-ScheduledTaskTrigger -AtLogOn -User $identity
      Principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
      Settings  = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    }
    Stop-Bot
    Register-ScheduledTask @task -Force | Out-Null
    Start-Bot
    Show-Status
  }
  'start' { Start-Bot; Show-Status }
  'stop' { Stop-Bot; Show-Status }
  'restart' { Stop-Bot; Start-Bot; Show-Status }
  'status' { Show-Status }
  'uninstall' {
    Stop-Bot
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $name -Confirm:$false }
    Show-Status
  }
}
