// StepForge's Windows input helper, built into build/windows/stepforge-hook.exe
// by scripts/build-windows-helpers.js with the C# 5 compiler that is part of
// Windows. It runs only while a recording session is open, except for the
// one-off reads below, and never uses the network.
//
//   stepforge-hook.exe watch <StepForge pid>
//     Prints a line for each click (CTX, WIN, ELEM, CLICK, SHOT). It never reads
//     the keyboard. See SFHook.Run for its commands.
//     STEPFORGE_SHOT_DIR and STEPFORGE_HIDE_CURSOR control click screenshots.
//   stepforge-hook.exe active-window
//     Prints the active window's area (see SFWindows.Active).
//   stepforge-hook.exe context [x y]
//     Prints the active window's title and app and the control at x, y.
//   stepforge-hook.exe capture-excluded <hwnd>
//     Prints "excluded" when Windows keeps that window out of screenshots.
//   stepforge-hook.exe responsive <pid>...
//     Takes StepForge's own processes out of power throttling.
using System;
using System.Collections.Concurrent;
using System.Globalization;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

[assembly: AssemblyTitle("StepForge click capture")]
[assembly: AssemblyDescription("Records clicks for StepForge while a recording is running")]

internal static class Program {
  private static int Main(string[] args) {
    string command = args.Length > 0 ? args[0] : "";
    try {
      switch (command) {
        case "watch":
          SFHook.Run(Number(args[1]));
          return 0;
        case "active-window":
          Console.Out.WriteLine(SFWindows.Active());
          return 0;
        case "context":
          SFContext.Print(args);
          return 0;
        case "capture-excluded":
          Console.Out.WriteLine(SFCaptureAffinity.Excluded(long.Parse(args[1], CultureInfo.InvariantCulture)) ? "excluded" : "unavailable");
          return 0;
        case "responsive":
          for (int i = 1; i < args.Length; i++) SFPower.Apply(Number(args[i]));
          return 0;
      }
      Console.Error.WriteLine("This is part of StepForge and isn't meant to be started on its own.");
      return 2;
    } catch (Exception e) {
      Console.Error.WriteLine(e.Message);
      return 1;
    }
  }

  private static uint Number(string text) {
    return uint.Parse(text, CultureInfo.InvariantCulture);
  }
}

internal static class SFHook {
  private const int WH_MOUSE_LL = 14;
  private const int WM_LBUTTONDOWN = 0x0201;
  private const int WM_RBUTTONDOWN = 0x0204;
  private const int WM_MBUTTONDOWN = 0x0207;
  private const int WM_XBUTTONDOWN = 0x020B;
  private const long UnixEpochMilliseconds = 62135596800000L;
  private const uint WM_QUIT = 0x0012;
  private const uint WM_RECORD = 0x8001; // WM_APP + 1: take the hook
  private const uint WM_PAUSE = 0x8002;  // WM_APP + 2: let it go

  private static uint AppProcessId;
  private static uint mainThread;
  private static volatile bool recording;
  private static IntPtr hook = IntPtr.Zero;
  private static LowLevelMouseProc proc = MouseHookCallback;
  private static readonly ConcurrentQueue<string> queue = new ConcurrentQueue<string>();
  private static readonly AutoResetEvent signal = new AutoResetEvent(false);
  private static readonly string ShotDir = Environment.GetEnvironmentVariable("STEPFORGE_SHOT_DIR");
  private static readonly ConcurrentQueue<long[]> shotQueue = new ConcurrentQueue<long[]>();
  private static readonly AutoResetEvent shotSignal = new AutoResetEvent(false);
  private static int shotCount;

  [StructLayout(LayoutKind.Sequential)]
  private struct RECT { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential)]
  private struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public uint dwFlags; }
  [StructLayout(LayoutKind.Sequential)]
  private struct BITMAPINFOHEADER {
    public int biSize, biWidth, biHeight; public short biPlanes, biBitCount;
    public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct CURSORINFO { public int cbSize, flags; public IntPtr hCursor; public POINT pt; }
  [StructLayout(LayoutKind.Sequential)]
  private struct ICONINFO { public bool fIcon; public int xHotspot, yHotspot; public IntPtr hbmMask, hbmColor; }

  [StructLayout(LayoutKind.Sequential)]
  private struct BITMAP { public int bmType, bmWidth, bmHeight, bmWidthBytes; public short bmPlanes, bmBitsPixel; public IntPtr bmBits; }

  [DllImport("gdi32.dll", EntryPoint = "GetObjectW")] private static extern int GetObject(IntPtr obj, int size, out BITMAP bitmap);
  [DllImport("gdi32.dll")] private static extern bool GdiFlush();
  [DllImport("user32.dll")] private static extern IntPtr MonitorFromPoint(POINT pt, uint flags);
  [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
  [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
  [DllImport("user32.dll")] private static extern bool GetCursorInfo(ref CURSORINFO info);
  [DllImport("user32.dll")] private static extern bool GetIconInfo(IntPtr icon, out ICONINFO info);
  [DllImport("user32.dll")] private static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr icon, int w, int h, uint step, IntPtr brush, uint flags);
  [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
  [DllImport("gdi32.dll")] private static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFOHEADER info, uint usage, out IntPtr bits, IntPtr section, uint offset);
  [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
  [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr obj);
  [DllImport("gdi32.dll")] private static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, uint rop);

  [StructLayout(LayoutKind.Sequential)]
  private struct POINT {
    public int x;
    public int y;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct MSLLHOOKSTRUCT {
    public POINT pt;
    public uint mouseData;
    public uint flags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct MSG {
    public IntPtr hwnd;
    public uint message;
    public UIntPtr wParam;
    public IntPtr lParam;
    public uint time;
    public POINT pt;
  }

  private delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern bool UnhookWindowsHookEx(IntPtr hhk);

  [DllImport("user32.dll")]
  private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

  [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr GetModuleHandle(string lpModuleName);

  [DllImport("user32.dll")]
  private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

  [DllImport("user32.dll")]
  private static extern bool TranslateMessage(ref MSG lpMsg);

  [DllImport("user32.dll")]
  private static extern IntPtr DispatchMessage(ref MSG lpMsg);

  [DllImport("user32.dll")]
  private static extern bool PeekMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern bool PostThreadMessage(uint idThread, uint msg, UIntPtr wParam, IntPtr lParam);

  [DllImport("kernel32.dll")]
  private static extern uint GetCurrentThreadId();

  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  private static extern IntPtr WindowFromPoint(POINT point);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);

  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr OpenProcess(uint processAccess, bool bInheritHandle, uint processId);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CloseHandle(IntPtr hObject);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool QueryFullProcessImageName(IntPtr hProcess, uint dwFlags, System.Text.StringBuilder lpExeName, ref uint lpdwSize);

  public static string GetFwTitle(IntPtr hwnd) {
    try {
      if (hwnd == IntPtr.Zero) return "";
      var sb = new System.Text.StringBuilder(512);
      GetWindowText(hwnd, sb, sb.Capacity);
      return sb.ToString();
    } catch { return ""; }
  }

  public static string GetFwApp(IntPtr hwnd) {
    try {
      if (hwnd == IntPtr.Zero) return "";
      uint pid = 0;
      GetWindowThreadProcessId(hwnd, out pid);
      if (pid == 0) return "";
      IntPtr hProc = OpenProcess(0x1000u, false, pid);
      if (hProc == IntPtr.Zero) return "";
      var sb = new System.Text.StringBuilder(260);
      uint sz = (uint)sb.Capacity;
      QueryFullProcessImageName(hProc, 0u, sb, ref sz);
      CloseHandle(hProc);
      string path = sb.ToString();
      return string.IsNullOrEmpty(path) ? "" : System.IO.Path.GetFileNameWithoutExtension(path);
    } catch { return ""; }
  }

  // Base64-encodes a string for safe line-protocol transmission; "-" for empty.
  public static string B64(string s) {
    if (string.IsNullOrEmpty(s)) return "-";
    try { return Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(s)); } catch { return "-"; }
  }

  private sealed class ElementSnapshot {
    public int X, Y, Generation;
    public long At;
    public IntPtr Window;
    public string Line;
    public System.Windows.Rect Area; // empty unless all of it is one control
  }
  private static volatile ElementSnapshot hoveredElement;
  private static int elementGeneration;
  [DllImport("user32.dll")]
  private static extern bool GetCursorPos(out POINT point);

  // UIA can block on another application's process. Keep it off the hook
  // thread and use only a fresh snapshot at the click: the same position, or
  // the same button or link when the mouse was still moving across it.
  private static void ElementLoop() {
    while (true) {
      if (!recording) { Thread.Sleep(75); continue; }
      bool vague = false;
      try {
        POINT point;
        if (GetCursorPos(out point)) {
          int generation = elementGeneration;
          long started = DateTime.UtcNow.Ticks;
          IntPtr window = GetForegroundWindow();
          SFElement target = SFElement.At(point.x, point.y);
          vague = target.Vague;
          string app = "";
          try {
            using (var process = System.Diagnostics.Process.GetProcessById(target.ProcessId)) { app = process.ProcessName; }
          } catch { }
          if (window == GetForegroundWindow()) {
            hoveredElement = new ElementSnapshot {
              X = point.x, Y = point.y, At = started, Window = window, Generation = generation,
              Area = target.Single ? target.Area : System.Windows.Rect.Empty,
              Line = "ELEM " + B64(target.Name) + " " + B64(target.Role) + " " + B64(target.AutomationId) + " " +
                B64(target.Tab) + " " + (target.TitleBar ? "1" : "0") + " " + (target.IsPassword ? "1" : "0") + " " + B64(app)
            };
          } else { hoveredElement = null; }
        }
      } catch { hoveredElement = null; }
      // Browsers first answer with the whole page while they look closer.
      Thread.Sleep(vague ? 25 : 75);
    }
  }

  /**
   * Runs until StepForge closes stdin, which Windows also does if StepForge
   * crashes. Commands on stdin, one per line: "record" takes the hook and
   * prints READY, "pause" lets it go, so nothing is hooked or read while
   * recording is paused.
   */
  public static void Run(uint appProcessId) {
    AppProcessId = appProcessId;
    // In a power-saving plan Windows starves background processes, and skips
    // a hook whose callback is slower than LowLevelHooksTimeout: clicks go
    // missing while the process looks healthy.
    SFPower.Apply((uint)System.Diagnostics.Process.GetCurrentProcess().Id);

    Thread writer = new Thread(WriterLoop);
    writer.IsBackground = true;
    writer.Start();
    Thread elements = new Thread(ElementLoop);
    elements.IsBackground = true;
    elements.SetApartmentState(ApartmentState.MTA);
    elements.Start();
    if (ShotDir != null) {
      Thread shooter = new Thread(ShotLoop);
      shooter.IsBackground = true;
      shooter.Priority = ThreadPriority.Highest;
      shooter.Start();
    }

    MSG msg;
    // Creates this thread's message queue, so the first command isn't lost.
    PeekMessage(out msg, IntPtr.Zero, 0, 0, 0);
    mainThread = GetCurrentThreadId();
    Thread commands = new Thread(CommandLoop);
    commands.IsBackground = true;
    commands.Start();

    try {
      while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) {
        if (msg.hwnd == IntPtr.Zero && msg.message == WM_RECORD) { Record(); continue; }
        if (msg.hwnd == IntPtr.Zero && msg.message == WM_PAUSE) { Pause(); continue; }
        TranslateMessage(ref msg);
        DispatchMessage(ref msg);
      }
    } finally {
      Pause();
    }
  }

  private static void CommandLoop() {
    try {
      string line;
      while ((line = Console.In.ReadLine()) != null) {
        if (line == "record") PostThreadMessage(mainThread, WM_RECORD, UIntPtr.Zero, IntPtr.Zero);
        else if (line == "pause") PostThreadMessage(mainThread, WM_PAUSE, UIntPtr.Zero, IntPtr.Zero);
      }
    } catch { }
    PostThreadMessage(mainThread, WM_QUIT, UIntPtr.Zero, IntPtr.Zero);
  }

  private static void Record() {
    if (hook != IntPtr.Zero) return;
    hook = SetWindowsHookEx(WH_MOUSE_LL, proc, GetModuleHandle(null), 0);
    if (hook == IntPtr.Zero) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    }
    recording = true;
    queue.Enqueue("READY");
    signal.Set();
  }

  private static void Pause() {
    recording = false;
    hoveredElement = null;
    if (hook != IntPtr.Zero) UnhookWindowsHookEx(hook);
    hook = IntPtr.Zero;
  }

  private static void WriterLoop() {
    try {
      while (true) {
        signal.WaitOne();
        string line;
        while (queue.TryDequeue(out line)) {
          Console.Out.WriteLine(line);
        }
        Console.Out.Flush();
      }
    } catch (System.IO.IOException) {
      // StepForge is gone.
      PostThreadMessage(mainThread, WM_QUIT, UIntPtr.Zero, IntPtr.Zero);
    }
  }

  // Off the hook thread: Windows drops a hook whose callback is slow.
  private static void ShotLoop() {
    while (true) {
      shotSignal.WaitOne();
      long[] r;
      while (shotQueue.TryDequeue(out r)) {
        string result = "-";
        // One still waiting when recording pauses would show the paused screen.
        try { if (recording) result = Shot((int)r[0], (int)r[1], r[2]); } catch { }
        queue.Enqueue("SHOT " + r[2] + " " + result);
        signal.Set();
      }
    }
  }

  // The clicked monitor as raw top-down BGRA in ShotDir. A GDI copy of the
  // screen never has the pointer in it, so the one showing now is drawn with
  // its hotspot exactly on the click. The screen under the pointer follows the
  // picture in the file, so the clicked text can be read without the pointer
  // over it. Returns "left top width height file", then that part's
  // "x y width height" in the picture.
  private static string Shot(int x, int y, long at) {
    POINT pt; pt.x = x; pt.y = y;
    var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfo(MonitorFromPoint(pt, 2), ref mi)) return "-";
    RECT m = mi.rcMonitor;
    int w = m.right - m.left, h = m.bottom - m.top;
    var bi = new BITMAPINFOHEADER(); bi.biSize = 40; bi.biWidth = w; bi.biHeight = -h; bi.biPlanes = 1; bi.biBitCount = 32;
    IntPtr screen = GetDC(IntPtr.Zero), mem = CreateCompatibleDC(screen), bits;
    IntPtr dib = CreateDIBSection(screen, ref bi, 0, out bits, IntPtr.Zero, 0);
    IntPtr old = SelectObject(mem, dib);
    try {
      if (dib == IntPtr.Zero || !BitBlt(mem, 0, 0, w, h, screen, m.left, m.top, 0x40CC0020)) return "-";
      var ci = new CURSORINFO(); ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
      ICONINFO ii;
      int px = 0, py = 0, pw = 0, ph = 0;
      byte[] under = null;
      if (Environment.GetEnvironmentVariable("STEPFORGE_HIDE_CURSOR") == null
          && GetCursorInfo(ref ci) && (ci.flags & 1) != 0 && GetIconInfo(ci.hCursor, out ii)) {
        BITMAP shape;
        if (GetObject(ii.hbmMask, Marshal.SizeOf(typeof(BITMAP)), out shape) != 0) {
          // A mask without a color bitmap holds two masks, one above the other.
          int tall = ii.hbmColor == IntPtr.Zero ? shape.bmHeight / 2 : shape.bmHeight;
          px = Math.Max(0, x - m.left - ii.xHotspot);
          py = Math.Max(0, y - m.top - ii.yHotspot);
          pw = Math.Max(0, Math.Min(w, x - m.left - ii.xHotspot + shape.bmWidth) - px);
          ph = Math.Max(0, Math.Min(h, y - m.top - ii.yHotspot + tall) - py);
          GdiFlush();
          under = new byte[pw * ph * 4];
          for (int row = 0; row < ph; row++)
            Marshal.Copy(new IntPtr(bits.ToInt64() + ((long)(py + row) * w + px) * 4), under, row * pw * 4, pw * 4);
        }
        DrawIconEx(mem, x - m.left - ii.xHotspot, y - m.top - ii.yHotspot, ci.hCursor, 0, 0, 0, IntPtr.Zero, 3);
        DeleteObject(ii.hbmMask);
        DeleteObject(ii.hbmColor);
      }
      string name = at + "-" + Interlocked.Increment(ref shotCount) + ".bgra";
      int rowBytes = w * 4;
      var buffer = new byte[rowBytes * 64];
      using (var file = new System.IO.FileStream(System.IO.Path.Combine(ShotDir, name), System.IO.FileMode.CreateNew)) {
        for (int row = 0; row < h; row += 64) {
          int n = Math.Min(64, h - row) * rowBytes;
          Marshal.Copy(new IntPtr(bits.ToInt64() + (long)row * rowBytes), buffer, 0, n);
          file.Write(buffer, 0, n);
        }
        if (under != null) file.Write(under, 0, under.Length);
      }
      return m.left + " " + m.top + " " + w + " " + h + " " + name +
        (under != null ? " " + px + " " + py + " " + pw + " " + ph : "");
    } finally {
      SelectObject(mem, old);
      DeleteObject(dib);
      DeleteDC(mem);
      ReleaseDC(IntPtr.Zero, screen);
    }
  }

  private static IntPtr MouseHookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0) {
      int message = wParam.ToInt32();
      string button = ButtonName(message, lParam);
      if (button != null) {
        MSLLHOOKSTRUCT data = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
        // Reject our windows at hook time, before a drag can move the bar
        // away from the press or the renderer can finish the session.
        uint targetPid;
        GetWindowThreadProcessId(WindowFromPoint(data.pt), out targetPid);
        if (targetPid == AppProcessId) return CallNextHookEx(hook, nCode, wParam, lParam);
        long unixMs = DateTime.UtcNow.Ticks / TimeSpan.TicksPerMillisecond - UnixEpochMilliseconds;
        // First, so the shot runs while the work below still holds the click.
        if (ShotDir != null) {
          shotQueue.Enqueue(new long[] { data.pt.x, data.pt.y, unixMs });
          shotSignal.Set();
        }
        // The window under the click, not the foreground one: this hook runs
        // before Windows activates the clicked window, so on the first click
        // into another app the foreground window is still the previous app.
        // All synchronous Win32 reads (no messages to other processes).
        IntPtr clicked = IntPtr.Zero;
        string area = "-";
        try { area = SFWindows.ForClick(data.pt.x, data.pt.y, out clicked); } catch { }
        try {
          IntPtr titled = clicked != IntPtr.Zero ? clicked : GetForegroundWindow();
          string t = GetFwTitle(titled), a = GetFwApp(titled);
          queue.Enqueue("CTX " + B64(t) + " " + B64(a) + " " + unixMs);
        } catch { }
        queue.Enqueue("WIN " + area);
        var target = hoveredElement;
        if (target != null && target.Generation == elementGeneration &&
            ((target.X == data.pt.x && target.Y == data.pt.y) || target.Area.Contains(data.pt.x, data.pt.y)) &&
            target.Window == GetForegroundWindow() && DateTime.UtcNow.Ticks - target.At < TimeSpan.TicksPerMillisecond * 300) {
          queue.Enqueue(target.Line);
        }
        Interlocked.Increment(ref elementGeneration);
        hoveredElement = null;
        queue.Enqueue("CLICK " + data.pt.x + " " + data.pt.y + " " + button + " " + unixMs);
        signal.Set();
      }
    }
    return CallNextHookEx(hook, nCode, wParam, lParam);
  }

  private static string ButtonName(int message, IntPtr lParam) {
    if (message == WM_LBUTTONDOWN) return "left";
    if (message == WM_RBUTTONDOWN) return "right";
    if (message == WM_MBUTTONDOWN) return "middle";
    if (message == WM_XBUTTONDOWN) {
      MSLLHOOKSTRUCT data = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
      uint xButton = (data.mouseData >> 16) & 0xffff;
      return xButton == 1 ? "x1" : "x2";
    }
    return null;
  }
}

// What a click at a point is on, for the step's title. Windows often answers
// with a part of it: the text or icon inside a link, or a wrapper with no name.
// This gives the button, link, field or row it belongs to.
internal sealed class SFElement {
  public string Name = "", Role = "", AutomationId = "", Tab = "";
  public bool IsPassword, TitleBar, Single, Vague;
  public int ProcessId;
  public System.Windows.Rect Area;

  private const int MaxDepth = 6;
  private static readonly ControlType[] Fields = { ControlType.Edit, ControlType.ComboBox };
  // One control all over: no part of it does something else.
  private static readonly ControlType[] Singles = {
    ControlType.Button, ControlType.Hyperlink, ControlType.MenuItem, ControlType.CheckBox, ControlType.RadioButton,
  };
  private static readonly ControlType[] Rows = {
    ControlType.TabItem, ControlType.SplitButton, ControlType.ListItem, ControlType.TreeItem, ControlType.DataItem, ControlType.HeaderItem,
  };
  private static readonly ControlType[] Containers = { ControlType.Document, ControlType.Window, ControlType.Pane };

  private static bool Is(ControlType[] types, ControlType type) { return Array.IndexOf(types, type) >= 0; }

  // ControlType.TabItem -> "tab item".
  private static string RoleName(ControlType type) {
    return System.Text.RegularExpressions.Regex.Replace(type.ProgrammaticName.Replace("ControlType.", ""), "([a-z])([A-Z])", "$1 $2").ToLowerInvariant();
  }

  public static SFElement At(int x, int y) {
    // Asked for with the element, as each later question is a round trip to the other app.
    var request = new CacheRequest();
    foreach (var property in new[] {
      AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.AutomationIdProperty,
      AutomationElement.IsPasswordProperty, AutomationElement.ProcessIdProperty, AutomationElement.BoundingRectangleProperty,
    }) request.Add(property);
    using (request.Activate()) {
      var found = AutomationElement.FromPoint(new System.Windows.Point(x, y));
      var chosen = found;
      string name = found.Cached.Name;
      bool decided = false;
      var result = new SFElement();
      var element = found;
      for (int depth = 0; element != null && depth <= MaxDepth; depth++) {
        var info = element.Cached;
        ControlType type = info.ControlType;
        if (depth > 0) {
          if (type == ControlType.TabItem) result.Tab = info.Name;
          if (type == ControlType.TitleBar) result.TitleBar = true;
        }
        if (!decided) {
          // A field counts even without a name: the text inside it is what was typed.
          if (Is(Fields, type)) { chosen = element; name = info.Name; decided = true; }
          else if (Is(Singles, type) || Is(Rows, type)) {
            string own = string.IsNullOrEmpty(info.Name) && Is(Singles, type) ? NameInside(element) : info.Name;
            // A row named after everything in it says less than the part clicked.
            bool wordy = Is(Rows, type) && own.Length > 80 && !string.IsNullOrEmpty(name);
            if (!string.IsNullOrEmpty(own) && !wordy) { chosen = element; name = own; decided = true; }
            else if (depth == 0 || Is(Singles, type)) { chosen = element; decided = true; }
          }
        }
        if (result.Tab != "" || result.TitleBar || (depth > 0 && type == ControlType.Window)) break;
        if (!decided && Is(Containers, type)) decided = true;
        element = TreeWalker.ControlViewWalker.GetParent(element, request);
      }
      var target = chosen.Cached;
      result.IsPassword = target.IsPassword || found.Cached.IsPassword;
      result.Name = result.IsPassword ? "Password" : name ?? "";
      result.Role = RoleName(target.ControlType);
      result.AutomationId = target.AutomationId;
      result.ProcessId = target.ProcessId;
      result.Area = target.BoundingRectangle;
      result.Single = Is(Singles, target.ControlType);
      result.Vague = Is(Containers, target.ControlType);
      return result;
    }
  }

  // An icon button's name is sometimes only on the icon.
  private static string NameInside(AutomationElement element) {
    try {
      var inner = element.FindFirst(TreeScope.Descendants, new NotCondition(new PropertyCondition(AutomationElement.NameProperty, "")));
      return inner == null ? "" : inner.Cached.Name;
    } catch { return ""; }
  }
}

// Which window a Window-mode capture shows: app/platform/windows/window-bounds.js
// has the rules.
internal static class SFWindows {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT {
    public int X, Y;
    public POINT(int x, int y) { X = x; Y = y; }
  }

  private const uint GA_ROOT = 2;
  private const uint GW_OWNER = 4;
  private const int GWL_STYLE = -16;
  private const int GWL_EXSTYLE = -20;
  private const int WS_CAPTION = 0x00C00000;
  private const int WS_EX_NOACTIVATE = 0x08000000;
  private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
  private static readonly IntPtr PerMonitorAwareV2 = new IntPtr(-4);

  [DllImport("user32.dll")]
  private static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")]
  private static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")]
  private static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
  private static extern int GetWindowLong(IntPtr hwnd, int index);
  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  private static extern IntPtr GetShellWindow();
  [DllImport("user32.dll")]
  private static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")]
  private static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")]
  private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetClassName(IntPtr hwnd, System.Text.StringBuilder name, int count);
  [DllImport("user32.dll")]
  private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("dwmapi.dll")]
  private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out RECT value, int size);

  // The area to show for a click at (x, y), physical pixels, as
  // "left top right bottom pid", or "-" when there is no window to show.
  // window is the window the click is for, even the taskbar or the desktop.
  public static string ForClick(int x, int y, out IntPtr window) {
    window = IntPtr.Zero;
    IntPtr previous = PhysicalPixels();
    try {
      IntPtr hit = WindowFromPoint(new POINT(x, y));
      IntPtr w = hit == IntPtr.Zero ? IntPtr.Zero : GetAncestor(hit, GA_ROOT);
      RECT area = new RECT();
      bool grown = false;
      for (int depth = 0; w != IntPtr.Zero && depth < 8 && IsPopup(w); depth++) {
        IntPtr owner = GetWindow(w, GW_OWNER);
        if (owner == IntPtr.Zero) {
          IntPtr active = GetForegroundWindow();
          if (SameProcess(w, active)) grown = Grow(ref area, grown, w);
          w = active;
          break;
        }
        grown = Grow(ref area, grown, w);
        w = owner;
      }
      window = w;
      return Describe(w, area, grown);
    } finally {
      Restore(previous);
    }
  }

  // The active window's area, in the same format.
  public static string Active() {
    IntPtr previous = PhysicalPixels();
    try {
      return Describe(GetForegroundWindow(), new RECT(), false);
    } finally {
      Restore(previous);
    }
  }

  private static string Describe(IntPtr w, RECT area, bool grown) {
    RECT frame;
    if (!Showable(w) || !Bounds(w, out frame)) return "-";
    if (grown) frame = Union(frame, area);
    uint pid;
    GetWindowThreadProcessId(w, out pid);
    return frame.Left + " " + frame.Top + " " + frame.Right + " " + frame.Bottom + " " + pid;
  }

  private static bool Showable(IntPtr w) {
    if (w == IntPtr.Zero || w == GetShellWindow() || !IsWindowVisible(w) || IsIconic(w)) return false;
    string name = ClassName(w);
    return name != "Progman" && name != "WorkerW" && name != "Shell_TrayWnd" && name != "Shell_SecondaryTrayWnd";
  }

  // Menus, dropdown lists, tooltips and toolbars that never take focus.
  private static bool IsPopup(IntPtr w) {
    if ((GetWindowLong(w, GWL_EXSTYLE) & WS_EX_NOACTIVATE) != 0) return true;
    // Menus, combo box lists and text box suggestions. The last two are separate
    // windows that name no owner.
    string name = ClassName(w);
    if (name == "#32768" || name == "ComboLBox" || name == "Auto-Suggest Dropdown") return true;
    return GetWindow(w, GW_OWNER) != IntPtr.Zero && (GetWindowLong(w, GWL_STYLE) & WS_CAPTION) != WS_CAPTION;
  }

  private static bool Bounds(IntPtr w, out RECT r) {
    if (DwmGetWindowAttribute(w, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT))) == 0
        && r.Right > r.Left && r.Bottom > r.Top) return true;
    return GetWindowRect(w, out r) && r.Right > r.Left && r.Bottom > r.Top;
  }

  private static bool Grow(ref RECT area, bool grown, IntPtr w) {
    RECT r;
    if (!Bounds(w, out r)) return grown;
    area = grown ? Union(area, r) : r;
    return true;
  }

  private static RECT Union(RECT a, RECT b) {
    RECT r;
    r.Left = Math.Min(a.Left, b.Left);
    r.Top = Math.Min(a.Top, b.Top);
    r.Right = Math.Max(a.Right, b.Right);
    r.Bottom = Math.Max(a.Bottom, b.Bottom);
    return r;
  }

  private static bool SameProcess(IntPtr a, IntPtr b) {
    if (a == IntPtr.Zero || b == IntPtr.Zero) return false;
    uint first, second;
    GetWindowThreadProcessId(a, out first);
    GetWindowThreadProcessId(b, out second);
    return first != 0 && first == second;
  }

  private static string ClassName(IntPtr w) {
    System.Text.StringBuilder name = new System.Text.StringBuilder(64);
    GetClassName(w, name, name.Capacity);
    return name.ToString();
  }

  private static IntPtr PhysicalPixels() {
    try { return SetThreadDpiAwarenessContext(PerMonitorAwareV2); } catch { return IntPtr.Zero; }
  }

  private static void Restore(IntPtr previous) {
    if (previous == IntPtr.Zero) return;
    try { SetThreadDpiAwarenessContext(previous); } catch { }
  }
}

// The active window and, with a point, the UI Automation element there, as
// "name base64" lines. For clicks the hook gave no CTX line for.
internal static class SFContext {
  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  public static void Print(string[] args) {
    IntPtr window = GetForegroundWindow();
    Line("windowTitle", SFHook.GetFwTitle(window));
    Line("appName", SFHook.GetFwApp(window));
    if (args.Length < 3) return;
    try {
      SFElement target = SFElement.At(int.Parse(args[1], CultureInfo.InvariantCulture), int.Parse(args[2], CultureInfo.InvariantCulture));
      Line("elementIsPassword", target.IsPassword ? "true" : "");
      Line("elementLabel", target.Name);
      Line("elementRole", target.Role);
    } catch { }
  }

  private static void Line(string name, string value) {
    Console.Out.WriteLine(name + " " + SFHook.B64(value));
  }
}

// Whether Windows really keeps the recording bar out of screenshots.
internal static class SFCaptureAffinity {
  private const uint WDA_EXCLUDEFROMCAPTURE = 0x11;

  [DllImport("user32.dll", SetLastError = true)]
  private static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
  [DllImport("dwmapi.dll")]
  private static extern int DwmIsCompositionEnabled(out bool enabled);

  public static bool Excluded(long hwnd) {
    uint affinity;
    bool composed;
    return GetWindowDisplayAffinity(new IntPtr(hwnd), out affinity) && affinity == WDA_EXCLUDEFROMCAPTURE
      && DwmIsCompositionEnabled(out composed) == 0 && composed;
  }
}

// Takes a process out of Windows Power Throttling (EcoQoS) and gives it high
// priority. app/win-power.js has the reasons.
internal static class SFPower {
  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_POWER_THROTTLING_STATE { public uint Version; public uint ControlMask; public uint StateMask; }

  const int ProcessPowerThrottling = 4;
  const uint PROCESS_POWER_THROTTLING_CURRENT_VERSION = 1;
  const uint PROCESS_POWER_THROTTLING_EXECUTION_SPEED = 0x1;
  const uint HIGH_PRIORITY_CLASS = 0x00000080;
  const uint PROCESS_SET_INFORMATION = 0x0200;
  const uint PROCESS_QUERY_INFORMATION = 0x0400;

  [DllImport("kernel32.dll", SetLastError=true)]
  static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetProcessInformation(IntPtr h, int cls, ref PROCESS_POWER_THROTTLING_STATE info, uint size);
  [DllImport("kernel32.dll")]
  static extern bool SetPriorityClass(IntPtr h, uint cls);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr h);

  public static void Apply(uint pid) {
    IntPtr h = OpenProcess(PROCESS_SET_INFORMATION | PROCESS_QUERY_INFORMATION, false, pid);
    if (h == IntPtr.Zero) return;
    try {
      PROCESS_POWER_THROTTLING_STATE s = new PROCESS_POWER_THROTTLING_STATE();
      s.Version = PROCESS_POWER_THROTTLING_CURRENT_VERSION;
      s.ControlMask = PROCESS_POWER_THROTTLING_EXECUTION_SPEED;
      s.StateMask = 0; // 0 => throttling off => opt out of EcoQoS
      SetProcessInformation(h, ProcessPowerThrottling, ref s, (uint)Marshal.SizeOf(s));
      SetPriorityClass(h, HIGH_PRIORITY_CLASS);
    } finally { CloseHandle(h); }
  }
}
