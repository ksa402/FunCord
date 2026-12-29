# Pictures of a (hidden) test window: controls hidden, then after a mouse move. snap.ps1 <pid> <dir>
param([int]$id, [string]$dir)
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices;
public class W { public delegate bool E(IntPtr h, IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumWindows(E e, IntPtr l);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr d, uint f);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr c, string k, string t);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
public struct R { public int l,t,r,b; }
public static IntPtr Top(uint id) { IntPtr f=IntPtr.Zero; EnumWindows((h,l)=>{ uint p; GetWindowThreadProcessId(h,out p); if(p==id&&IsWindowVisible(h)&&FindWindowEx(h,IntPtr.Zero,"FunCordVideo",null)!=IntPtr.Zero){f=h;return false;} return true;},IntPtr.Zero); return f; } }
'@
[void][W]::SetProcessDPIAware()
$h = [W]::Top($id); $v = [W]::FindWindowEx($h, [IntPtr]::Zero, "FunCordVideo", $null)
while (-not [W]::IsWindowVisible($v)) { $n = [W]::FindWindowEx($h, $v, "FunCordVideo", $null); if ($n -eq [IntPtr]::Zero) { break }; $v = $n }
"window $h video $v visible $([W]::IsWindowVisible($v))"
function Save($name) { $r = New-Object W+R; [void][W]::GetWindowRect($h, [ref]$r); $b = New-Object Drawing.Bitmap ($r.r-$r.l), ($r.b-$r.t); $g=[Drawing.Graphics]::FromImage($b); $d=$g.GetHdc(); [void][W]::PrintWindow($h,$d,2); $g.ReleaseHdc($d); $b.Save("$dir\$name.png"); "$name $($b.Width)x$($b.Height)" }
Save "watch-idle"
[void][W]::PostMessage($v, 0x200, [IntPtr]0, [IntPtr]((40 -shl 16) -bor 50)); Start-Sleep -m 700
Save "watch-bar"
if ($env:RIGHT) { [void][W]::PostMessage($v, 0x205, [IntPtr]0, [IntPtr]((150 -shl 16) -bor 300)); Start-Sleep -m 500; Save "watch-right" }
