param(
  [Parameter(Mandatory = $true)][long]$GodotHwnd,
  [Parameter(Mandatory = $true)][long]$ElectronPid,
  [Parameter(Mandatory = $true)][long]$GodotPid,
  [Parameter(Mandatory = $true)][string]$OutPng
)

$src = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class Verify {
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lp);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h, int idx);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] static extern int GetWindowTextW(IntPtr h, StringBuilder sb, int max);
  delegate bool EnumProc(IntPtr h, IntPtr lp);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  static string W(IntPtr h) { var sb = new StringBuilder(256); GetWindowTextW(h, sb, 256); return sb.ToString(); }
  public static List<long> TopsOf(uint pid) {
    var l = new List<long>();
    EnumWindows((h, lp) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid) l.Add(h.ToInt64()); return true; }, IntPtr.Zero);
    return l;
  }
  public static long Parent(long h) { return GetParent(new IntPtr(h)).ToInt64(); }
  public static int Style(long h) { return GetWindowLongW(new IntPtr(h), -16); }
  public static int Ex(long h) { return GetWindowLongW(new IntPtr(h), -20); }
  public static bool Vis(long h) { return IsWindowVisible(new IntPtr(h)); }
  public static long Owner(long h) { return GetWindow(new IntPtr(h), 4).ToInt64(); }
  public static RECT Client(long h) { RECT r; GetClientRect(new IntPtr(h), out r); return r; }
  public static RECT WinRect(long h) { RECT r; GetWindowRect(new IntPtr(h), out r); return r; }
  public static bool Shot(long h, IntPtr hdc) { return PrintWindow(new IntPtr(h), hdc, 2); }
  public static string Title(long h) { return W(new IntPtr(h)); }
}
'@
Add-Type -TypeDefinition $src -Language CSharp
Add-Type -AssemblyName System.Drawing

$ew = 0
foreach ($t in [Verify]::TopsOf([uint32]$ElectronPid)) {
  if ([Verify]::Title($t) -like 'anfogame*') { $ew = $t; break }
}
$parent = [Verify]::Parent($GodotHwnd)
"ELECTRON HWND: $ew  TITLE: $([Verify]::Title($ew))"
"GODOT PARENT == ELECTRON: $($parent -eq $ew)  (parent=$parent)"
$style = [Verify]::Style($GodotHwnd)
$ex = [Verify]::Ex($GodotHwnd)
"STYLE: 0x{0:X8}  WS_CHILD={1} WS_VISIBLE={2} WS_CAPTION={3} WS_THICKFRAME={4} WS_POPUP={5}" -f $style, (($style -band 0x40000000) -ne 0), (($style -band 0x10000000) -ne 0), (($style -band 0xC00000) -ne 0), (($style -band 0x40000) -ne 0), (($style -band 0x80000000) -ne 0)
"EXSTYLE: 0x{0:X8}  WS_EX_APPWINDOW={1}" -f $ex, (($ex -band 0x40000) -ne 0)
$tv = 0
foreach ($w in [Verify]::TopsOf([uint32]$GodotPid)) {
  if ([Verify]::Vis($w) -and ([Verify]::Owner($w) -eq 0) -and ([Verify]::Parent($w) -eq 0)) { $tv++ }
}
"GODOT TOP-LEVEL VISIBLE WINDOWS: $tv (expect 0)"
$gr = [Verify]::Client($GodotHwnd); $er = [Verify]::Client($ew)
"GODOT CLIENT: $($gr.R - $gr.L) x $($gr.B - $gr.T)   ELECTRON CLIENT: $($er.R - $er.L) x $($er.B - $er.T)"

$wr = [Verify]::WinRect($ew)
$width = $wr.R - $wr.L; $height = $wr.B - $wr.T
$bmp = New-Object System.Drawing.Bitmap($width, $height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
$ok = [Verify]::Shot($ew, $hdc)
$g.ReleaseHdc($hdc); $g.Dispose()
$bmp.Save($OutPng, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
"PRINTWINDOW OK: $ok  SAVED: $OutPng (${width}x${height})"
