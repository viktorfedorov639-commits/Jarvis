# Shift+C в Проводнике → выделенные файлы на телефон (DeskPilot).
# Перехват клавиатуры ставится ТОЛЬКО пока на переднем плане окно Проводника и снимается, как только
# активным становится другое окно (игра, браузер), — в остальных программах Shift+C работает как обычно.
# Выводит в stdout строки JSON: {"send":["C:\\путь", ...]}. Завершается, когда DeskPilot закрывает stdin.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$src = @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public static class DPExplorerHook {
  delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);
  delegate void WinEventDelegate(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);

  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, LowLevelKeyboardProc fn, IntPtr mod, uint thread);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int n, IntPtr w, IntPtr l);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventDelegate fn, uint pid, uint tid, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
  [DllImport("user32.dll")] static extern bool MessageBeep(uint type);

  [StructLayout(LayoutKind.Sequential)] struct RECT { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO {
    public int cbSize; public int flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret;
  }

  static IntPtr kbHook = IntPtr.Zero;
  static LowLevelKeyboardProc kbProc = KeyProc;   // держим ссылки, иначе сборщик мусора уберёт делегаты
  static WinEventDelegate fgProc = OnForeground;
  static Form ui;
  static readonly bool debug = Environment.GetEnvironmentVariable("DP_HOOK_DEBUG") == "1";
  static void Dbg(string s) { if (debug) { Console.Out.WriteLine("{\"debug\":\"" + s.Replace("\\", "/").Replace("\"", "'") + "\"}"); Console.Out.Flush(); } }

  static string ClassOf(IntPtr h) { var sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }
  static string TitleOf(IntPtr h) { var sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }
  static bool IsExplorer(IntPtr h) { var c = ClassOf(h); return c == "CabinetWClass" || c == "ExploreWClass"; }
  static bool Down(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }

  // Фокус в списке файлов или на самом окне, но не в поле ввода (переименование, адрес, поиск).
  // Поля ввода в Проводнике — Edit (с курсором ввода) или XAML-поля (InputSite) — туда Shift+C не трогаем.
  static readonly string[] FileListClasses = { "DirectUIHWND", "CabinetWClass", "ShellTabWindowClass", "DUIViewWndClassName", "SHELLDLL_DefView" };
  static bool FocusInFileList(IntPtr fg) {
    var gi = new GUITHREADINFO(); gi.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
    if (!GetGUIThreadInfo(GetWindowThreadProcessId(fg, IntPtr.Zero), ref gi)) return false;
    if (gi.hwndCaret != IntPtr.Zero) { Dbg("caret in " + ClassOf(gi.hwndCaret)); return false; }
    string cls = gi.hwndFocus == IntPtr.Zero ? "" : ClassOf(gi.hwndFocus);
    Dbg("focus=" + cls);
    return Array.IndexOf(FileListClasses, cls) >= 0;
  }

  static void Update() {
    bool want = IsExplorer(GetForegroundWindow());
    Dbg("fg=" + ClassOf(GetForegroundWindow()) + " hook=" + want);
    if (want && kbHook == IntPtr.Zero) kbHook = SetWindowsHookEx(13, kbProc, GetModuleHandle(null), 0);
    else if (!want && kbHook != IntPtr.Zero) { UnhookWindowsHookEx(kbHook); kbHook = IntPtr.Zero; }
  }

  static void OnForeground(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time) { Update(); }

  static IntPtr KeyProc(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0 && (wParam == (IntPtr)0x100 || wParam == (IntPtr)0x104)) {
      int vk = Marshal.ReadInt32(lParam);
      if (vk == 0x43 && Down(0x10) && !Down(0x11) && !Down(0x12) && !Down(0x5B) && !Down(0x5C)) {
        IntPtr fg = GetForegroundWindow();
        Dbg("shift+c fg=" + ClassOf(fg) + " fileList=" + FocusInFileList(fg));
        if (IsExplorer(fg) && FocusInFileList(fg)) {
          // В обработчике перехвата нельзя долго работать — выделение читаем чуть позже, в своём потоке окна.
          ui.BeginInvoke(new Action(() => SendSelection(fg)));
          return (IntPtr)1; // клавишу «съедаем», чтобы Проводник не прыгнул к файлу на «С»
        }
      }
    }
    return CallNextHookEx(kbHook, nCode, wParam, lParam);
  }

  static object Get(object o, string name) { return o.GetType().InvokeMember(name, BindingFlags.GetProperty, null, o, null); }
  static object Call(object o, string name, params object[] a) { return o.GetType().InvokeMember(name, BindingFlags.InvokeMethod, null, o, a); }

  // Выделенные файлы окна Проводника через Shell.Application. Во вкладках Windows 11 у всех вкладок
  // один HWND — берём вкладку, чьё имя папки совпадает с заголовком окна (это активная вкладка).
  public static List<string> Selected(IntPtr hwnd) {
    var result = new List<string>();
    var fallback = new List<string>();
    string title = TitleOf(hwnd);
    object shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
    object wins = Call(shell, "Windows");
    int n = (int)Get(wins, "Count");
    for (int i = 0; i < n; i++) {
      object w = null;
      try { w = Call(wins, "Item", i); } catch { }
      if (w == null) continue;
      try {
        if (Convert.ToInt64(Get(w, "HWND")) != hwnd.ToInt64()) continue;
        object items = Call(Get(w, "Document"), "SelectedItems");
        var paths = new List<string>();
        int c = (int)Get(items, "Count");
        for (int j = 0; j < c; j++) {
          string p = (string)Get(Call(items, "Item", j), "Path");
          if (!string.IsNullOrEmpty(p) && File.Exists(p)) paths.Add(p);
        }
        string loc = (string)Get(w, "LocationName");
        if (!string.IsNullOrEmpty(loc) && title.StartsWith(loc)) { result = paths; break; }
        if (fallback.Count == 0) fallback = paths;
      } catch { }
    }
    return result.Count > 0 ? result : fallback;
  }

  static string Json(List<string> paths) {
    var sb = new StringBuilder("{\"send\":[");
    for (int i = 0; i < paths.Count; i++) {
      if (i > 0) sb.Append(',');
      sb.Append('"');
      foreach (char ch in paths[i]) {
        if (ch == '\\' || ch == '"') sb.Append('\\').Append(ch);
        else if (ch < 0x20) sb.AppendFormat("\\u{0:x4}", (int)ch);
        else sb.Append(ch);
      }
      sb.Append('"');
    }
    return sb.Append("]}").ToString();
  }

  static void SendSelection(IntPtr fg) {
    try {
      var paths = Selected(fg);
      if (paths.Count == 0) { MessageBeep(0x30); return; } // ничего не выделено (папки не отправляем)
      Console.Out.WriteLine(Json(paths));
      Console.Out.Flush();
    } catch (Exception e) {
      Console.Out.WriteLine("{\"error\":\"" + e.Message.Replace("\\", "/").Replace("\"", "'") + "\"}");
      Console.Out.Flush();
    }
  }

  public static void Run() {
    ui = new Form();
    var h = ui.Handle; // создаём окно-«почтальон» для BeginInvoke, само окно не показываем
    SetWinEventHook(3, 3, IntPtr.Zero, fgProc, 0, 0, 0); // EVENT_SYSTEM_FOREGROUND, WINEVENT_OUTOFCONTEXT
    Update();
    // DeskPilot закрыл stdin (вышел или упал) — завершаемся, перехват не остаётся сиротой.
    var watch = new Thread(() => { try { while (Console.In.ReadLine() != null) { } } catch { } Environment.Exit(0); });
    watch.IsBackground = true;
    watch.Start();
    Console.Out.WriteLine("{\"ready\":true}");
    Console.Out.Flush();
    Application.Run();
  }
}
'@

Add-Type -TypeDefinition $src -Language CSharp -ReferencedAssemblies System.Windows.Forms
[DPExplorerHook]::Run()
