# Generates the VSTerm application icon set (PNG + multi-size ICO) in resources/win32.
# Design: dark rounded square with a blue prompt chevron and a light underscore (same motif as the titlebar icon).
param(
	[string]$OutDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'resources\win32')
)

Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

public static class VSTermIcons {
	private static GraphicsPath RoundRect(RectangleF r, float radius) {
		var p = new GraphicsPath();
		float d = radius * 2f;
		p.AddArc(r.X, r.Y, d, d, 180, 90);
		p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
		p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
		p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
		p.CloseFigure();
		return p;
	}

	private static Pen RoundPen(Color c, float w) {
		var p = new Pen(c, w);
		p.StartCap = LineCap.Round;
		p.EndCap = LineCap.Round;
		p.LineJoin = LineJoin.Round;
		return p;
	}

	public static Bitmap Render(int size) {
		var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
		using (var g = Graphics.FromImage(bmp)) {
			g.SmoothingMode = SmoothingMode.AntiAlias;
			g.PixelOffsetMode = PixelOffsetMode.HighQuality;
			g.Clear(Color.Transparent);
			float s = size / 32f;
			// Background plate (inset a little so the icon is not clipped when rendered on any background)
			var rect = new RectangleF(2f * s, 2f * s, 28f * s, 28f * s);
			using (var path = RoundRect(rect, 6.5f * s))
			using (var brush = new LinearGradientBrush(rect, Color.FromArgb(255, 32, 44, 62), Color.FromArgb(255, 10, 14, 20), 90f)) {
				g.FillPath(brush, path);
				using (var border = new Pen(Color.FromArgb(255, 59, 130, 246), Math.Max(1f, 1.6f * s))) {
					g.DrawPath(border, path);
				}
			}
			// Prompt chevron ">"
			using (var p = RoundPen(Color.FromArgb(255, 88, 166, 255), 3.1f * s)) {
				g.DrawLines(p, new[] { new PointF(9.5f * s, 10.5f * s), new PointF(15.5f * s, 16f * s), new PointF(9.5f * s, 21.5f * s) });
			}
			// Underscore cursor "_"
			using (var p = RoundPen(Color.FromArgb(255, 230, 237, 243), 3.1f * s)) {
				g.DrawLine(p, 18.6f * s, 21.5f * s, 24.6f * s, 21.5f * s);
			}
		}
		return bmp;
	}

	public static void SavePng(string path, int size) {
		using (var bmp = Render(size)) {
			bmp.Save(path, ImageFormat.Png);
		}
	}

	public static byte[] PngBytes(int size) {
		using (var bmp = Render(size))
		using (var ms = new MemoryStream()) {
			bmp.Save(ms, ImageFormat.Png);
			return ms.ToArray();
		}
	}

	// Classic 32bpp DIB icon entry (BITMAPINFOHEADER + bottom-up BGRA XOR bitmap + empty AND mask).
	// Most compatible representation for small icon sizes; large sizes use PNG compression.
	private static byte[] DibBytes(int size) {
		using (var bmp = Render(size))
		using (var ms = new MemoryStream())
		using (var bw = new BinaryWriter(ms)) {
			var data = bmp.LockBits(new Rectangle(0, 0, size, size), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
			int xorSize = size * size * 4;
			int andStride = ((size + 31) / 32) * 4;
			int andSize = andStride * size;
			try {
				bw.Write((uint)40);               // biSize
				bw.Write((int)size);              // biWidth
				bw.Write((int)(size * 2));        // biHeight (XOR + AND)
				bw.Write((ushort)1);              // biPlanes
				bw.Write((ushort)32);             // biBitCount
				bw.Write((uint)0);                // biCompression = BI_RGB
				bw.Write((uint)(xorSize + andSize)); // biSizeImage
				bw.Write((int)0); bw.Write((int)0); bw.Write((uint)0); bw.Write((uint)0);
				var row = new byte[size * 4];
				for (int y = size - 1; y >= 0; y--) {
					System.Runtime.InteropServices.Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), row, 0, row.Length);
					bw.Write(row); // BGRA, bottom-up
				}
				bw.Write(new byte[andSize]); // AND mask: 0 = use alpha channel
			} finally {
				bmp.UnlockBits(data);
			}
			return ms.ToArray();
		}
	}

	// ICO file; small sizes as DIB entries, large sizes PNG-compressed (standard for Windows icons).
	public static void SaveIco(string path, int[] sizes) {
		var images = new byte[sizes.Length][];
		for (int i = 0; i < sizes.Length; i++) {
			images[i] = sizes[i] >= 128 ? PngBytes(sizes[i]) : DibBytes(sizes[i]);
		}
		using (var fs = File.Create(path))
		using (var bw = new BinaryWriter(fs)) {
			bw.Write((ushort)0);            // reserved
			bw.Write((ushort)1);            // type: icon
			bw.Write((ushort)sizes.Length); // image count
			int offset = 6 + 16 * sizes.Length;
			for (int i = 0; i < sizes.Length; i++) {
				byte dim = sizes[i] >= 256 ? (byte)0 : (byte)sizes[i];
				bw.Write(dim);              // width
				bw.Write(dim);              // height
				bw.Write((byte)0);          // palette colors
				bw.Write((byte)0);          // reserved
				bw.Write((ushort)1);        // color planes
				bw.Write((ushort)32);       // bits per pixel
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

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
[VSTermIcons]::SaveIco((Join-Path $OutDir 'code.ico'), [int[]]@(16, 20, 24, 32, 40, 48, 64, 128, 256))
[VSTermIcons]::SavePng((Join-Path $OutDir 'code_150x150.png'), 150)
[VSTermIcons]::SavePng((Join-Path $OutDir 'code_70x70.png'), 70)
[VSTermIcons]::SavePng((Join-Path $OutDir 'vsterm_512x512.png'), 512)
Write-Output "icons written to $OutDir"
