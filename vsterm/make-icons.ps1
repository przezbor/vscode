# Generates the Terminal application icon set (PNG + multi-size ICO) in resources/win32
# from the Windows Terminal icon used in the title bar (256x256 PNG).
# If Windows Terminal is installed, its per-size targetsize art is embedded as-is in the ICO;
# otherwise (or for sizes it does not ship) the 256px source is scaled with high-quality bicubic.
param(
	[string]$SourcePng = (Join-Path (Split-Path -Parent $PSScriptRoot) 'src\vs\workbench\contrib\vsterm\browser\media\terminal-icon.png'),
	[string]$OutDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'resources\win32'),
	[string]$FrameSourceDir = ''
)

Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

public static class TerminalIcons {
	private static Bitmap ToArgb(Bitmap source) {
		if (source.PixelFormat == PixelFormat.Format32bppArgb) {
			return new Bitmap(source);
		}
		var copy = new Bitmap(source.Width, source.Height, PixelFormat.Format32bppArgb);
		using (var g = Graphics.FromImage(copy)) {
			g.CompositingMode = CompositingMode.SourceCopy;
			g.DrawImage(source, new Rectangle(0, 0, source.Width, source.Height));
		}
		return copy;
	}

	private static Bitmap Resize(Bitmap source, int size) {
		if (source.Width == size && source.Height == size) {
			return ToArgb(source);
		}
		var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
		using (var g = Graphics.FromImage(bmp)) {
			g.CompositingMode = CompositingMode.SourceCopy;
			g.CompositingQuality = CompositingQuality.HighQuality;
			g.InterpolationMode = InterpolationMode.HighQualityBicubic;
			g.SmoothingMode = SmoothingMode.HighQuality;
			g.PixelOffsetMode = PixelOffsetMode.HighQuality;
			using (var attributes = new ImageAttributes()) {
				attributes.SetWrapMode(WrapMode.TileFlipXY);
				g.DrawImage(source, new Rectangle(0, 0, size, size), 0, 0, source.Width, source.Height, GraphicsUnit.Pixel, attributes);
			}
		}
		return bmp;
	}

	private static byte[] PngBytes(Bitmap bmp) {
		using (var ms = new MemoryStream()) {
			bmp.Save(ms, ImageFormat.Png);
			return ms.ToArray();
		}
	}

	// Classic 32bpp DIB icon entry (BITMAPINFOHEADER + bottom-up BGRA XOR bitmap + empty AND mask).
	private static byte[] DibBytes(Bitmap bmp) {
		using (var argb = ToArgb(bmp))
		using (var ms = new MemoryStream())
		using (var bw = new BinaryWriter(ms)) {
			int size = argb.Width;
			var data = argb.LockBits(new Rectangle(0, 0, size, size), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
			int xorSize = size * size * 4;
			int andStride = ((size + 31) / 32) * 4;
			int andSize = andStride * size;
			try {
				bw.Write((uint)40);
				bw.Write((int)size);
				bw.Write((int)(size * 2));
				bw.Write((ushort)1);
				bw.Write((ushort)32);
				bw.Write((uint)0);
				bw.Write((uint)(xorSize + andSize));
				bw.Write((int)0); bw.Write((int)0); bw.Write((uint)0); bw.Write((uint)0);
				var row = new byte[size * 4];
				for (int y = size - 1; y >= 0; y--) {
					System.Runtime.InteropServices.Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), row, 0, row.Length);
					bw.Write(row);
				}
				bw.Write(new byte[andSize]);
			} finally {
				argb.UnlockBits(data);
			}
			return ms.ToArray();
		}
	}

	public static void SaveResizedPng(string sourcePng, int size, string outputPng) {
		using (var source = new Bitmap(sourcePng))
		using (var bmp = Resize(source, size)) {
			bmp.Save(outputPng, ImageFormat.Png);
		}
	}

	public static void SaveIco(string sourcePng, string frameSourceDir, string outputIco) {
		int[] sizes = { 16, 20, 24, 32, 40, 48, 64, 128, 256 };
		var images = new byte[sizes.Length][];
		using (var source = new Bitmap(sourcePng)) {
			for (int i = 0; i < sizes.Length; i++) {
				int size = sizes[i];
				string official = string.IsNullOrEmpty(frameSourceDir)
					? null
					: Path.Combine(frameSourceDir, "Square44x44Logo.targetsize-" + size + ".png");
				if (official != null && File.Exists(official)) {
					if (size >= 128) {
						images[i] = File.ReadAllBytes(official);
					} else {
						using (var frame = new Bitmap(official)) {
							images[i] = DibBytes(frame);
						}
					}
				} else if (size >= 128) {
					using (var resized = Resize(source, size)) {
						images[i] = PngBytes(resized);
					}
				} else {
					using (var resized = Resize(source, size)) {
						images[i] = DibBytes(resized);
					}
				}
			}
		}
		using (var fs = File.Create(outputIco))
		using (var bw = new BinaryWriter(fs)) {
			bw.Write((ushort)0);
			bw.Write((ushort)1);
			bw.Write((ushort)sizes.Length);
			int offset = 6 + 16 * sizes.Length;
			for (int i = 0; i < sizes.Length; i++) {
				byte dim = sizes[i] >= 256 ? (byte)0 : (byte)sizes[i];
				bw.Write(dim);
				bw.Write(dim);
				bw.Write((byte)0);
				bw.Write((byte)0);
				bw.Write((ushort)1);
				bw.Write((ushort)32);
				bw.Write((uint)images[i].Length);
				bw.Write((uint)offset);
				offset += images[i].Length;
			}
			for (int i = 0; i < sizes.Length; i++) {
				bw.Write(images[i]);
			}
		}
	}
}
"@ -ReferencedAssemblies System.Drawing

if (-not (Test-Path -LiteralPath $SourcePng)) {
	throw "Source icon not found: $SourcePng"
}

if (-not $FrameSourceDir) {
	$candidates = @()
	$terminalPackage = Get-ChildItem 'C:\Program Files\WindowsApps' -Directory -Filter 'Microsoft.WindowsTerminal_*' -ErrorAction SilentlyContinue |
		Sort-Object Name -Descending | Select-Object -First 1
	if ($terminalPackage) {
		$candidates += (Join-Path $terminalPackage.FullName 'Images')
	}
	$appx = Get-AppxPackage -Name 'Microsoft.WindowsTerminal' -ErrorAction SilentlyContinue | Sort-Object Version -Descending | Select-Object -First 1
	if ($appx -and $appx.InstallLocation) {
		$candidates += (Join-Path $appx.InstallLocation 'Images')
	}
	foreach ($images in $candidates) {
		if (Test-Path -LiteralPath (Join-Path $images 'Square44x44Logo.targetsize-256.png')) {
			$FrameSourceDir = $images
			break
		}
	}
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$sourcePath = (Resolve-Path -LiteralPath $SourcePng).Path
[TerminalIcons]::SaveIco($sourcePath, $FrameSourceDir, (Join-Path $OutDir 'code.ico'))
[TerminalIcons]::SaveResizedPng($sourcePath, 150, (Join-Path $OutDir 'code_150x150.png'))
[TerminalIcons]::SaveResizedPng($sourcePath, 70, (Join-Path $OutDir 'code_70x70.png'))
if ($FrameSourceDir) {
	Write-Output "ICO frame source: $FrameSourceDir"
}
Write-Output "icons written to $OutDir"
