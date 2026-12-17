# Long-lived helper: reads one VS Code folder/workspace path per line and brings its window forward.
# Windows blocks background programs from taking focus. Sending a no-op key makes this process the
# latest input source, so it may pass that right to VS Code, which then picks the right window.
param([string]$CodeExe)
[Console]::InputEncoding = New-Object Text.UTF8Encoding $false
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Focus {
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);
  public static bool Grant() {
    keybd_event(0xE8, 0, 0, UIntPtr.Zero); keybd_event(0xE8, 0, 2, UIntPtr.Zero); // 0xE8 is unassigned
    return AllowSetForegroundWindow(-1);
  }
}
'@
while ($null -ne ($target = [Console]::In.ReadLine())) {
  if (-not $target) { continue }
  [void][Focus]::Grant()
  Start-Process -FilePath $CodeExe -ArgumentList ('"' + $target + '"')
}
