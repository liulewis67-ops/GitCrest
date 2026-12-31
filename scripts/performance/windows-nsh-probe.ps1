# Address only the test process. No SendInput, cursor moves, or display changes.
if (!('NshScrollProbe' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.IO;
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
    [DllImport("kernel32.dll")] static extern IntPtr CreateWaitableTimerExW(IntPtr attrs, string name, uint flags, uint access);
    [DllImport("kernel32.dll")] static extern bool SetWaitableTimer(IntPtr timer, ref long due, int period, IntPtr fn, IntPtr arg, bool resume);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeoutW(IntPtr h, uint msg, IntPtr wp, IntPtr lp,
        uint flags, uint timeout, out IntPtr result);
    [DllImport("dwmapi.dll")] static extern int DwmFlush();

    // Independent clocks for diagnosing long gaps. A WM_NULL round trip tests
    // whether the probe window is processing messages. DwmFlush samples the
    // compositor from a separate thread. Neither is a presentation counter.
    public sealed class DispatchSampler : IDisposable {
        readonly Thread ui, dwm;
        volatile bool stop;
        public DispatchSampler(IntPtr h, int pid, string folder) {
            ui = new Thread(() => {
                using var log = new StreamWriter(Path.Combine(folder, "dispatch.txt"));
                while (!stop && GetWindowThreadProcessId(h, out int owner) != 0 && owner == pid) {
                    var start = Stopwatch.GetTimestamp();
                    var ok = SendMessageTimeoutW(h, 0, IntPtr.Zero, IntPtr.Zero, 2, 200, out _);
                    log.WriteLine($"{start} {Stopwatch.GetTimestamp()} {ok}");
                    Thread.Sleep(7);
                }
            }) {IsBackground = true};
            dwm = new Thread(() => {
                using var log = new StreamWriter(Path.Combine(folder, "dwm.txt"));
                while (!stop) {
                    var start = Stopwatch.GetTimestamp();
                    if (DwmFlush() != 0) break;
                    var end = Stopwatch.GetTimestamp();
                    log.WriteLine($"{start} {end}");
                    if (end - start < Stopwatch.Frequency / 1000) Thread.Sleep(8);
                }
            }) {IsBackground = true};
            ui.Start(); dwm.Start();
        }
        public void Dispose() {
            stop = true;
            ui.Join(500); dwm.Join(500);
        }
    }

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

    // Read GPUI's stderr on a dedicated thread. These are draw-log arrival
    // intervals (subject to scheduler jitter), never monitor present times.
    public static Process Launch(ProcessStartInfo info, string path) {
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.WindowStyle = ProcessWindowStyle.Hidden;
        info.RedirectStandardError = true;
        var log = new StreamWriter(path, false, new System.Text.UTF8Encoding(false)) { AutoFlush = true };
        var app = Process.Start(info);
        var reader = app.StandardError;
        new Thread(() => {
            using (log) {
                string line;
                while ((line = reader.ReadLine()) != null)
                    log.WriteLine(Stopwatch.GetTimestamp() + " " + line);
            }
        }) { IsBackground = true }.Start();
        return app;
    }

    public static void OpenHistory(IntPtr h, int pid) {
        if (GetWindowThreadProcessId(h, out int owner) == 0 || owner != pid)
            throw new Exception("Test window exited.");
        // F8 is bound in the probe's temporary profile only.
        if (!PostMessageW(h, 0x100, (IntPtr)0x77, (IntPtr)0x420001) ||
            !PostMessageW(h, 0x101, (IntPtr)0x77, (IntPtr)unchecked((int)0xc0420001)))
            throw new Exception("Could not switch to history.");
    }

    public static void Enlarge(IntPtr h) {
        if (!SetWindowPos(h, IntPtr.Zero, 0, 0, GetSystemMetrics(0), GetSystemMetrics(1), 0x0016))
            throw new Exception("Could not resize test window.");
    }

    public static long[] Run(IntPtr h, int pid, string stage, int seconds, bool fast, bool drive120) {
        // Sleep(1) can round to a whole 15.6ms system timer tick, bunching two
        // 120Hz inputs together. Use a high-resolution process-local timer.
        IntPtr timer = CreateWaitableTimerExW(IntPtr.Zero, null, 2, 0x100002);
        if (timer == IntPtr.Zero) throw new Exception("Missing high-resolution timer.");
        try { return RunTimed(h, pid, stage, seconds, fast, drive120, timer); }
        finally { CloseHandle(timer); }
    }

    static long[] RunTimed(IntPtr h, int pid, string stage, int seconds, bool fast, bool drive120, IntPtr timer) {
        var origin = new Point();
        if (!GetClientRect(h, out Rect r) || !ClientToScreen(h, ref origin))
            throw new Exception("Missing client area.");
        double dpi = GetDpiForWindow(h) / 96.0;
        bool fine = stage == "fractional" || stage.EndsWith("-fine"), hover = stage == "toolbar";
        int hz = fine || hover ? 120 : fast ? 24 : 8;
        if (stage == "idle") { Thread.Sleep(seconds * 1000); return Array.Empty<long>(); }
        // Timestamp each actual post without disk I/O. If the driver itself
        // wakes late, the next few inputs can arrive in a burst.
        var sent = new long[hz * seconds];
        int n = 0;
        var clock = Stopwatch.StartNew();
        while (true) {
            double t = clock.Elapsed.TotalSeconds;
            if (t >= seconds) break;
            if (t * hz < n) {
                long due = (long)((t - (double)n / hz) * 10000000);
                if (due < 0 && (!SetWaitableTimer(timer, ref due, 0, IntPtr.Zero, IntPtr.Zero, false)
                        || WaitForSingleObject(timer, 2000) != 0))
                    throw new Exception("Could not schedule input.");
                continue;
            }
            if (GetWindowThreadProcessId(h, out int owner) == 0 || owner != pid)
                throw new Exception("Test window exited.");
            int x = r.right * 2 / 3, y = r.bottom / 2;
            if (stage.StartsWith("files")) { x = (int)(125 * dpi); y = (int)(260 * dpi); }
            if (stage.StartsWith("history")) { x = r.right / 3; y = (int)(220 * dpi); }
            int delta = ((n / hz) % 2 == 0 ? -1 : 1) * (fine ? fast ? 24 : 8 : 120);
            if (hover) {
                x = (int)((.06 + .88 * Math.Abs(1 - (t * 2) % 2)) * r.right);
                y = (int)(62 * dpi);
            } else { x += origin.x; y += origin.y; }
            if (!PostMessageW(h, hover ? 0x200u : 0x20Au, hover ? IntPtr.Zero : (IntPtr)(delta << 16),
                              (IntPtr)((x & 65535) | (y << 16))))
                throw new Exception("Failed to post test input.");
            sent[n] = Stopwatch.GetTimestamp();
            // Stress only. Request a paint at each fine input, in addition to
            // normal VSync callbacks. DWM still controls physical presentation.
            if (drive120 && fine && !PostMessageW(h, 0x000Fu, IntPtr.Zero, IntPtr.Zero))
                throw new Exception("Failed to post paint request.");
            n++;
        }
        Array.Resize(ref sent, n);
        return sent;
    }
}
'@
}
