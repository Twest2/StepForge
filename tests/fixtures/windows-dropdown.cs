// For tests/unit/windows-dropdown.test.js, compiled together with
// packaging/windows/stepforge-hook.cs. Opens real dropdown lists in a small
// window and prints what Window mode would show for a click on each, as
// "name | list area | area shown". Sends no mouse or keyboard input.
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class DropdownFixture {
  [StructLayout(LayoutKind.Sequential)]
  private struct RECT { public int Left, Top, Right, Bottom; }
  private delegate bool EnumProc(IntPtr hwnd, IntPtr data);

  [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr hwnd, int message, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool EnumThreadWindows(uint thread, EnumProc proc, IntPtr data);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int count);
  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();

  private static bool Wait(Func<bool> done) {
    for (int i = 0; i < 500; i++) {
      Application.DoEvents();
      if (done()) return true;
      Thread.Sleep(10);
    }
    return false;
  }

  private static bool Find(string className, out RECT area) {
    bool found = false;
    RECT result = new RECT();
    EnumThreadWindows(GetCurrentThreadId(), (hwnd, data) => {
      StringBuilder name = new StringBuilder(64);
      GetClassName(hwnd, name, name.Capacity);
      if (name.ToString() == className && IsWindowVisible(hwnd)) found = GetWindowRect(hwnd, out result);
      return !found;
    }, IntPtr.Zero);
    area = result;
    return found;
  }

  private static string Shown(int x, int y) {
    IntPtr window;
    return SFWindows.ForClick(x, y, out window);
  }

  private static void Report(Form form, string name, string className) {
    RECT list = new RECT();
    if (!Wait(() => Find(className, out list))) throw new Exception(name + " did not open");
    string area = "";
    // A list that is still opening is not under its own middle yet.
    Wait(() => (area = Shown((list.Left + list.Right) / 2, (list.Top + list.Bottom) / 2)) != "-");
    if (GetForegroundWindow() != form.Handle) { Console.WriteLine("lost focus"); Environment.Exit(0); }
    Console.WriteLine(name + "|" + list.Left + " " + list.Top + " " + list.Right + " " + list.Bottom + "|" + area);
  }

  [STAThread]
  private static void Main() {
    SetProcessDpiAwarenessContext(new IntPtr(-4));
    Form form = new Form { Text = "StepForge dropdown test", TopMost = true, StartPosition = FormStartPosition.Manual,
      Location = new Point(200, 200), ClientSize = new Size(500, 220) };
    string[] colours = { "Red", "Green", "Blue" };
    ComboBox inside = new ComboBox { Location = new Point(20, 20), Width = 180, DropDownStyle = ComboBoxStyle.DropDownList };
    ComboBox outside = new ComboBox { Location = new Point(20, 190), Width = 180, DropDownStyle = ComboBoxStyle.DropDownList };
    inside.Items.AddRange(colours);
    outside.Items.AddRange(colours);
    TextBox text = new TextBox { Location = new Point(260, 20), Width = 180,
      AutoCompleteMode = AutoCompleteMode.Suggest, AutoCompleteSource = AutoCompleteSource.CustomSource };
    text.AutoCompleteCustomSource.AddRange(colours);
    form.Controls.AddRange(new Control[] { inside, outside, text });
    form.Show();
    form.Activate();
    SetForegroundWindow(form.Handle);
    if (!Wait(() => GetForegroundWindow() == form.Handle)) { Console.WriteLine("lost focus"); return; }

    Point corner = form.PointToScreen(new Point(490, 150));
    Console.WriteLine("window||" + Shown(corner.X, corner.Y));
    foreach (ComboBox box in new[] { inside, outside }) {
      box.DroppedDown = true;
      Report(form, box == inside ? "list inside" : "list past the edge", "ComboLBox");
      box.DroppedDown = false;
      RECT gone;
      Wait(() => !Find("ComboLBox", out gone));
    }
    text.Focus();
    PostMessage(text.Handle, 0x0102, new IntPtr('r'), IntPtr.Zero); // WM_CHAR
    Report(form, "suggestions", "Auto-Suggest Dropdown");
    form.Close();
  }
}
