param(
	[string]$TitlePattern = 'Code - OSS',
	[string]$Out = 'C:\Users\xeno\AppData\Local\Temp\opencode\shot.png'
)

Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Win32Shot {
	public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
	[DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
	[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
	[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
	[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
	[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
	[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
	[DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);
	[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

$script:found = [IntPtr]::Zero
$script:foundTitle = ''
$callback = [Win32Shot+EnumWindowsProc]{
	param($hWnd, $lParam)
	if ([Win32Shot]::IsWindowVisible($hWnd)) {
		$sb = New-Object System.Text.StringBuilder 512
		[void][Win32Shot]::GetWindowText($hWnd, $sb, 512)
		$title = $sb.ToString()
		if ($title -like "*$TitlePattern*") {
			$script:found = $hWnd
			$script:foundTitle = $title
		}
	}
	return $true
}
[void][Win32Shot]::EnumWindows($callback, [IntPtr]::Zero)
if ($script:found -eq [IntPtr]::Zero) {
	Write-Output "NO_WINDOW"
	exit 1
}

[void][Win32Shot]::ShowWindow($script:found, 9)   # SW_RESTORE
[void][Win32Shot]::SetForegroundWindow($script:found)
Start-Sleep -Milliseconds 600

$rect = New-Object Win32Shot+RECT
# DWMWA_EXTENDED_FRAME_BOUNDS excludes the invisible resize borders of Windows 10/11 windows.
$hr = [Win32Shot]::DwmGetWindowAttribute($script:found, 9, [ref]$rect, [System.Runtime.InteropServices.Marshal]::SizeOf($rect))
if ($hr -ne 0) {
	[void][Win32Shot]::GetWindowRect($script:found, [ref]$rect)
}
$w = $rect.Right - $rect.Left
$h = $rect.Bottom - $rect.Top
if ($w -le 0 -or $h -le 0) { Write-Output "BAD_RECT"; exit 1 }

$bmp = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($rect.Left, $rect.Top, 0, 0, $bmp.Size)
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
Write-Output "$Out ${w}x${h} '$($script:foundTitle)'"
