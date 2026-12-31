# Address only the test process. No SendInput, cursor moves, or display changes.
if (!('NshScrollProbe' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class NshScrollProbe {
    struct Rect { public int left, top, right, bottom; }
    struct Point { public int x, y; }
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out Rect bounds);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref Point point);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint msg, IntPtr wp, IntPtr lp);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, uint flags);
    delegate bool Callback(IntPtr h, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr data);

    public static IntPtr Find(int pid) {
        IntPtr found = IntPtr.Zero;
        EnumWindows((h, _) => {
            if (GetWindowThreadProcessId(h, out int owner) != 0 && owner == pid &&
                GetClientRect(h, out Rect r) && r.right > 700 && r.bottom > 480) {
                found = h;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        if (found != IntPtr.Zero && !SetWindowPos(found, (IntPtr)1,
            GetSystemMetrics(76) + GetSystemMetrics(78) + 100, 50, 0, 0, 0x0051))
            throw new Exception("Could not place the test window offscreen.");
        return found;
    }

    public static int Run(IntPtr h, int pid, string stage, int seconds) {
        var origin = new Point();
        if (!GetClientRect(h, out Rect r) || !ClientToScreen(h, ref origin))
            throw new Exception("Missing client area.");
        double dpi = GetDpiForWindow(h) / 96.0;
        bool fine = stage == "fractional", hover = stage == "toolbar";
        int hz = fine || hover ? 120 : 8;
        if (stage == "idle") { Thread.Sleep(seconds * 1000); return 0; }
        int n = 0;
        var clock = Stopwatch.StartNew();
        while (clock.Elapsed.TotalSeconds < seconds) {
            double t = clock.Elapsed.TotalSeconds;
            if (t * hz < n) { Thread.Sleep(1); continue; }
            if (GetWindowThreadProcessId(h, out int owner) == 0 || owner != pid)
                throw new Exception("Test window exited.");
            int x = r.right * 2 / 3, y = r.bottom / 2;
            if (stage == "files") { x = (int)(125 * dpi); y = (int)(230 * dpi); }
            int delta = ((n / hz) % 2 == 0 ? -1 : 1) * (fine ? 8 : 120);
            if (hover) {
                x = (int)((.06 + .88 * Math.Abs(1 - (t * 2) % 2)) * r.right);
                y = (int)(62 * dpi);
            } else { x += origin.x; y += origin.y; }
            if (!PostMessageW(h, hover ? 0x200u : 0x20Au, hover ? IntPtr.Zero : (IntPtr)(delta << 16),
                              (IntPtr)((x & 65535) | (y << 16))))
                throw new Exception("Failed to post test input.");
            n++;
        }
        return n;
    }
}
'@
}
