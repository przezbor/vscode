param(
	[string]$UserDataDir = 'C:\Users\xeno\AppData\Local\Temp\opencode\terminal-pkg-data',
	[string]$ExtDir = 'C:\Users\xeno\AppData\Local\Temp\opencode\terminal-pkg-exts',
	[string]$LogFile = 'C:\Users\xeno\AppData\Local\Temp\opencode\terminal-pkg-out.log',
	[string]$ExtraArgs = ''
)

$exe = Join-Path (Split-Path -Parent $PSScriptRoot) '..\dist\Terminal\Terminal.exe'
$exe = (Resolve-Path $exe).Path
Remove-Item Env:VSCODE_DEV -ErrorAction SilentlyContinue
$argList = @('--user-data-dir', "`"$UserDataDir`"", '--extensions-dir', "`"$ExtDir`"", '--skip-release-notes', '--skip-welcome', '--disable-telemetry', '--disable-workspace-trust', '--new-window')
if ($ExtraArgs) {
	$argList += $ExtraArgs.Split(' ')
}

Start-Process -FilePath $exe -ArgumentList $argList -WorkingDirectory (Split-Path -Parent $exe) -RedirectStandardOutput $LogFile -RedirectStandardError "$LogFile.err"
