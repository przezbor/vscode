param(
	[string]$UserDataDir = 'C:\Users\xeno\AppData\Local\Temp\opencode\terminal-dev-data',
	[string]$ExtDir = 'C:\Users\xeno\AppData\Local\Temp\opencode\terminal-dev-exts',
	[string]$LogFile = 'C:\Users\xeno\AppData\Local\Temp\opencode\terminal-dev-out.log',
	[string]$ExtraArgs = ''
)

$repo = Split-Path -Parent $PSScriptRoot
$env:NODE_ENV = 'development'
$env:VSCODE_DEV = '1'
$env:VSCODE_CLI = '1'
$env:ELECTRON_ENABLE_LOGGING = '1'
$env:ELECTRON_ENABLE_STACK_DUMPING = '1'

$exe = Join-Path $repo '.build\electron\Code - OSS.exe'
$argList = @('"."', '--user-data-dir', "`"$UserDataDir`"", '--extensions-dir', "`"$ExtDir`"", '--skip-release-notes', '--skip-welcome', '--disable-telemetry', '--disable-workspace-trust', '--new-window')
if ($ExtraArgs) {
	$argList += $ExtraArgs.Split(' ')
}

Start-Process -FilePath $exe -ArgumentList $argList -WorkingDirectory $repo -RedirectStandardOutput $LogFile -RedirectStandardError "$LogFile.err"
