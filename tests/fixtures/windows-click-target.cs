// For tests/unit/windows-click-target.test.js, compiled together with
// packaging/windows/stepforge-hook.cs. Shows real controls in a small window
// and prints what a click on the middle of each would be named after, as
// "name | role | label | password". Sends no mouse or keyboard input.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Threading;

internal static class ClickTargetFixture {
  [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();

  private static FrameworkElement Icon() {
    return new Rectangle { Width = 24, Height = 24, Fill = Brushes.Black };
  }

  private static StackPanel Row(params UIElement[] children) {
    var row = new StackPanel { Orientation = Orientation.Horizontal };
    foreach (var child in children) row.Children.Add(child);
    return row;
  }

  private static T Named<T>(T element, string name) where T : DependencyObject {
    AutomationProperties.SetName(element, name);
    return element;
  }

  [STAThread]
  private static void Main() {
    SetProcessDPIAware();
    var text = new TextBlock { Text = "Save changes", FontSize = 20 };
    var icon = Icon();
    var field = Named(new TextBox { Text = "private words", FontSize = 20, Width = 200 }, "Comment");
    var password = new PasswordBox { Password = "hunter2", FontSize = 20, Width = 200 };
    var item = new TextBlock { Text = "Report.xlsx", FontSize = 20 };
    var list = new ListBox();
    list.Items.Add(Named(new ListBoxItem { Content = item }, "Report.xlsx"));
    var plain = new TextBlock { Text = "Plain words", FontSize = 20 };
    var panel = new StackPanel { Margin = new Thickness(20) };
    foreach (UIElement child in new UIElement[] {
      Named(new Button { Content = Row(Icon(), text) }, "Save changes"), Named(new Button { Content = icon }, "Delete file"), field, password, list, plain,
    }) panel.Children.Add(child);
    var window = new Window {
      Title = "Click target", Content = panel, Topmost = true, ShowActivated = false,
      Width = 400, Height = 400, WindowStartupLocation = WindowStartupLocation.CenterScreen,
    };
    var targets = new Dictionary<string, FrameworkElement> {
      { "button text", text }, { "icon", icon }, { "field", field }, { "password", password }, { "list item", item }, { "plain text", plain },
    };
    window.ContentRendered += (sender, e) => {
      var points = new Dictionary<string, Point>();
      foreach (var pair in targets) points[pair.Key] = pair.Value.PointToScreen(new Point(pair.Value.ActualWidth / 2, pair.Value.ActualHeight / 2));
      // UI Automation asks this window's own thread, so the questions come from another.
      new Thread(() => {
        try {
          Thread.Sleep(300);
          foreach (var pair in points) {
            SFElement target = SFElement.At((int)pair.Value.X, (int)pair.Value.Y);
            Console.WriteLine(pair.Key + "|" + target.Role + "|" + target.Name + "|" + target.IsPassword);
          }
        } catch (Exception error) { Console.WriteLine(error); }
        window.Dispatcher.BeginInvoke(new Action(window.Close));
      }) { IsBackground = true }.Start();
    };
    new Application().Run(window);
  }
}
