# Долгоживущий помощник: принимает JSON-команды построчно в stdin, отвечает JSON в stdout.
# Работает только локально, ничего не отправляет в сеть.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$src = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class DPWin {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO l);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, uint f, StringBuilder s, ref uint n);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] static extern IntPtr GetClipboardOwner();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string n);
  [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint f);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);

  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion u; }

  const uint KEYUP = 2, UNICODE = 4;
  static readonly Dictionary<string, string> descCache = new Dictionary<string, string>();

  public static long Foreground() { return GetForegroundWindow().ToInt64(); }

  public static string Title(long hwnd) {
    var sb = new StringBuilder(512);
    GetWindowText(new IntPtr(hwnd), sb, sb.Capacity);
    return sb.ToString();
  }

  public static uint Pid(long hwnd) { uint pid; GetWindowThreadProcessId(new IntPtr(hwnd), out pid); return pid; }

  public static string ExePath(uint pid) {
    IntPtr h = OpenProcess(0x1000, false, pid);
    if (h == IntPtr.Zero) return "";
    try {
      var sb = new StringBuilder(1024); uint n = (uint)sb.Capacity;
      return QueryFullProcessImageName(h, 0, sb, ref n) ? sb.ToString() : "";
    } finally { CloseHandle(h); }
  }

  public static string Description(string path) {
    if (String.IsNullOrEmpty(path)) return "";
    string d;
    if (descCache.TryGetValue(path, out d)) return d;
    try { d = FileVersionInfo.GetVersionInfo(path).FileDescription ?? ""; } catch { d = ""; }
    descCache[path] = d;
    return d;
  }

  public static uint IdleMs() {
    var l = new LASTINPUTINFO(); l.cbSize = (uint)Marshal.SizeOf(l);
    GetLastInputInfo(ref l);
    return (uint)Environment.TickCount - l.dwTime;
  }

  public static uint ClipSeq() { return GetClipboardSequenceNumber(); }

  public static long ClipOwnerPid() {
    IntPtr h = GetClipboardOwner();
    if (h == IntPtr.Zero) return 0;
    uint pid; GetWindowThreadProcessId(h, out pid); return pid;
  }

  // Форматы, которыми менеджеры паролей помечают секретные данные.
  public static bool ClipExcluded() {
    string[] names = { "ExcludeClipboardContentFromMonitorProcessing", "Clipboard Viewer Ignore" };
    foreach (var n in names) if (IsClipboardFormatAvailable(RegisterClipboardFormat(n))) return true;
    return false;
  }

  public static bool Focus(long hwnd) {
    var h = new IntPtr(hwnd);
    return IsWindow(h) && SetForegroundWindow(h);
  }

  static INPUT Key(ushort vk, ushort scan, uint flags) {
    var i = new INPUT(); i.type = 1;
    i.u.ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags };
    return i;
  }

  public static uint TypeText(string text) {
    var list = new List<INPUT>();
    foreach (char c in text) {
      if (c == '\r') continue;
      if (c == '\n') { list.Add(Key(0x0D, 0, 0)); list.Add(Key(0x0D, 0, KEYUP)); continue; }
      list.Add(Key(0, c, UNICODE)); list.Add(Key(0, c, UNICODE | KEYUP));
    }
    if (list.Count == 0) return 0;
    return SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
  }

  public static uint Paste() {
    var keys = new INPUT[] {
      Key(0x11, 0, 0), Key(0x56, 0, 0), Key(0x56, 0, KEYUP), Key(0x11, 0, KEYUP)
    };
    return SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(INPUT)));
  }

  // Вставка из горячей клавиши вида Ctrl+Alt+1: пользователь ещё держит Alt/Shift/Win, и Ctrl+V
  // превратился бы в Ctrl+Alt+V. Отпускаем их программно; пустая клавиша 0xE8 перед этим не даёт
  // отпусканию Alt открыть меню окна.
  public static uint PasteClean() {
    var keys = new INPUT[] {
      Key(0xE8, 0, 0), Key(0xE8, 0, KEYUP),
      Key(0x12, 0, KEYUP), Key(0x10, 0, KEYUP), Key(0x5B, 0, KEYUP), Key(0x5C, 0, KEYUP),
      Key(0x11, 0, 0), Key(0x56, 0, 0), Key(0x56, 0, KEYUP), Key(0x11, 0, KEYUP)
    };
    return SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(INPUT)));
  }

  // ---- Агент Jarvis: мышь, сочетания клавиш, окна. Координаты — физические пиксели экрана. ----
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);

  public static void DpiAware() { SetProcessDPIAware(); }

  static INPUT Mouse(uint flags, uint data) {
    var i = new INPUT(); i.type = 0;
    i.u.mi = new MOUSEINPUT { dwFlags = flags, mouseData = data };
    return i;
  }

  public static uint Click(int x, int y, string button, bool dbl) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(40);
    uint down = 0x0002, up = 0x0004;
    if (button == "right") { down = 0x0008; up = 0x0010; }
    if (button == "middle") { down = 0x0020; up = 0x0040; }
    var list = new List<INPUT> { Mouse(down, 0), Mouse(up, 0) };
    if (dbl) { list.Add(Mouse(down, 0)); list.Add(Mouse(up, 0)); }
    return SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
  }

  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x; public int y; }

  // Пульт телефона: абсолютные координаты для трансляции экрана и относительные для тачпада.
  public static bool MoveTo(int x, int y) { return SetCursorPos(x, y); }

  public static bool MoveBy(int dx, int dy) {
    POINT p;
    if (!GetCursorPos(out p)) return false;
    return SetCursorPos(p.x + dx, p.y + dy);
  }

  public static uint MouseButton(string button, bool down) {
    uint flag = 0x0002;
    if (button == "right") flag = down ? 0x0008u : 0x0010u;
    else if (button == "middle") flag = down ? 0x0020u : 0x0040u;
    else flag = down ? 0x0002u : 0x0004u;
    return SendInput(1, new INPUT[] { Mouse(flag, 0) }, Marshal.SizeOf(typeof(INPUT)));
  }

  public static uint Scroll(int x, int y, int notches) {
    SetCursorPos(x, y);
    var i = new INPUT[] { Mouse(0x0800, unchecked((uint)(notches * 120))) };
    return SendInput(1, i, Marshal.SizeOf(typeof(INPUT)));
  }

  public static uint Wheel(int notches) {
    var i = new INPUT[] { Mouse(0x0800, unchecked((uint)(notches * 120))) };
    return SendInput(1, i, Marshal.SizeOf(typeof(INPUT)));
  }

  static readonly Dictionary<string, ushort> VK = new Dictionary<string, ushort> {
    {"ctrl",0x11},{"control",0x11},{"shift",0x10},{"alt",0x12},{"win",0x5B},{"enter",0x0D},{"return",0x0D},
    {"esc",0x1B},{"escape",0x1B},{"tab",0x09},{"space",0x20},{"backspace",0x08},{"delete",0x2E},{"del",0x2E},
    {"insert",0x2D},{"home",0x24},{"end",0x23},{"pageup",0x21},{"pagedown",0x22},{"up",0x26},{"down",0x28},
    {"left",0x25},{"right",0x27},{"printscreen",0x2C},{"capslock",0x14}
  };

  // «ctrl+shift+esc», «alt+tab», «enter», «f5», «a».
  public static uint Keys(string combo) {
    var vks = new List<ushort>();
    foreach (var raw in combo.ToLowerInvariant().Split('+')) {
      var k = raw.Trim(); ushort vk;
      if (VK.TryGetValue(k, out vk)) vks.Add(vk);
      else if (k.Length >= 2 && k[0] == 'f' && char.IsDigit(k[1])) vks.Add((ushort)(0x6F + int.Parse(k.Substring(1))));
      else if (k.Length == 1 && char.IsLetterOrDigit(k[0])) vks.Add((ushort)char.ToUpperInvariant(k[0]));
      else throw new ArgumentException("Неизвестная клавиша: " + k);
    }
    var list = new List<INPUT>();
    foreach (var vk in vks) list.Add(Key(vk, 0, 0));
    for (int i = vks.Count - 1; i >= 0; i--) list.Add(Key(vks[i], 0, KEYUP));
    return SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
  }

  public static List<string> Windows() {
    var res = new List<string>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var t = Title(h.ToInt64());
      if (t.Length > 0 && t != "Program Manager") res.Add(t);
      return true;
    }, IntPtr.Zero);
    return res;
  }

  // ---- VPN: системный прокси Windows (тот же, что в «Параметры → Сеть → Прокси») ----
  [DllImport("wininet.dll", SetLastError = true)] static extern bool InternetSetOption(IntPtr h, int option, IntPtr buffer, int len);
  const string INET = @"Software\Microsoft\Windows\CurrentVersion\Internet Settings";

  public static string SysProxy(bool enable, string server, string bypass) {
    using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(INET, true)) {
      if (enable) {
        k.SetValue("ProxyServer", server);
        k.SetValue("ProxyOverride", bypass);
        k.SetValue("ProxyEnable", 1, Microsoft.Win32.RegistryValueKind.DWord);
      } else {
        k.SetValue("ProxyEnable", 0, Microsoft.Win32.RegistryValueKind.DWord);
      }
    }
    InternetSetOption(IntPtr.Zero, 39, IntPtr.Zero, 0); // INTERNET_OPTION_SETTINGS_CHANGED
    InternetSetOption(IntPtr.Zero, 37, IntPtr.Zero, 0); // INTERNET_OPTION_REFRESH
    return SysProxyState();
  }

  public static string SysProxyState() {
    using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(INET, false)) {
      var on = Convert.ToInt32(k.GetValue("ProxyEnable", 0)) == 1;
      return on ? (string)k.GetValue("ProxyServer", "") : "";
    }
  }

  // Выводит на передний план первое видимое окно, в заголовке которого есть подстрока.
  public static string Activate(string part) {
    IntPtr found = IntPtr.Zero; string title = "";
    var p = part.ToLowerInvariant();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var t = Title(h.ToInt64());
      if (t.ToLowerInvariant().Contains(p)) { found = h; title = t; return false; }
      return true;
    }, IntPtr.Zero);
    if (found == IntPtr.Zero) return "";
    if (IsIconic(found)) ShowWindow(found, 9);
    // Нажатие Alt снимает запрет Windows на смену активного окна чужим процессом.
    var alt = new INPUT[] { Key(0x12, 0, 0), Key(0x12, 0, KEYUP) };
    SendInput(2, alt, Marshal.SizeOf(typeof(INPUT)));
    BringWindowToTop(found);
    SetForegroundWindow(found);
    return title;
  }

  // Медиаклавиша (громкость, пауза, следующий трек): vk 0xAD…0xB3.
  public static uint MediaKey(int vk) {
    var keys = new INPUT[] { Key((ushort)vk, 0, 0), Key((ushort)vk, 0, KEYUP) };
    return SendInput(2, keys, Marshal.SizeOf(typeof(INPUT)));
  }

  // ---- Закрепление на панели задач: канонический глагол taskbarpin через IContextMenu ----
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHParseDisplayName(string name, IntPtr bc, out IntPtr pidl, uint sfgaoIn, out uint sfgaoOut);
  [DllImport("shell32.dll")] static extern int SHGetDesktopFolder(out IDPShellFolder folder);
  [DllImport("ole32.dll")] static extern void CoTaskMemFree(IntPtr p);

  [ComImport, Guid("000214E6-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDPShellFolder {
    [PreserveSig] int ParseDisplayName(IntPtr hwnd, IntPtr pbc, [MarshalAs(UnmanagedType.LPWStr)] string pszDisplayName, out uint pchEaten, out IntPtr ppidl, ref uint pdwAttributes);
    [PreserveSig] int EnumObjects(IntPtr hwnd, uint grfFlags, out IntPtr ppenumIDList);
    [PreserveSig] int BindToObject(IntPtr pidl, IntPtr pbc, [In] ref Guid riid, out IntPtr ppv);
    [PreserveSig] int BindToStorage(IntPtr pidl, IntPtr pbc, [In] ref Guid riid, out IntPtr ppv);
    [PreserveSig] int CompareIDs(IntPtr lParam, IntPtr pidl1, IntPtr pidl2);
    [PreserveSig] int CreateViewObject(IntPtr hwndOwner, [In] ref Guid riid, out IntPtr ppv);
    [PreserveSig] int GetAttributesOf(uint cidl, [In, MarshalAs(UnmanagedType.LPArray)] IntPtr[] apidl, ref uint rgfInOut);
    [PreserveSig] int GetUIObjectOf(IntPtr hwndOwner, uint cidl, [In, MarshalAs(UnmanagedType.LPArray)] IntPtr[] apidl, [In] ref Guid riid, IntPtr rgfReserved, out IntPtr ppv);
    [PreserveSig] int GetDisplayNameOf(IntPtr pidl, uint uFlags, IntPtr pName);
    [PreserveSig] int SetNameOf(IntPtr hwnd, IntPtr pidl, [MarshalAs(UnmanagedType.LPWStr)] string pszName, uint uFlags, out IntPtr ppidlOut);
  }

  [ComImport, Guid("000214e4-0000-0000-c000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDPContextMenu {
    [PreserveSig] int QueryContextMenu(IntPtr hMenu, uint indexMenu, uint idCmdFirst, uint idCmdLast, uint uFlags);
    void InvokeCommand(IntPtr pici);
    [PreserveSig] int GetCommandString(uint idCmd, uint uType, IntPtr pReserved, IntPtr pszName, uint cchMax);
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CMINVOKECOMMANDINFOEX {
    public uint cbSize;
    public uint fMask;
    public IntPtr hwnd;
    public IntPtr lpVerb;
    public IntPtr lpParameters;
    public IntPtr lpDirectory;
    public int nShow;
    public uint dwHotKey;
    public IntPtr hIcon;
    public IntPtr lpTitle;
    public IntPtr lpVerbW;
    public IntPtr lpParametersW;
    public IntPtr lpDirectoryW;
    public IntPtr lpTitleW;
    public int ptInvokeX;
    public int ptInvokeY;
  }

  [DllImport("user32.dll")] static extern IntPtr CreatePopupMenu();
  [DllImport("user32.dll")] static extern bool DestroyMenu(IntPtr hMenu);

  const uint CMF_EXTENDEDVERBS = 0x100;
  const uint CMF_OPTIMIZEFORINVOKE = 0x800;
  const uint GCS_VERBW = 6;

  // Вызывает глагол контекстного меню файла (тот же, что при клике правой кнопкой).
  // Панель задач Windows 11 прячет taskbarpin среди расширенных команд: меню строим явно
  // и ищем глагол по имени, затем вызываем по смещению команды.
  public static void InvokeVerb(string path, string verb) {
    IntPtr pidl; uint attr;
    int hr = SHParseDisplayName(path, IntPtr.Zero, out pidl, 0, out attr);
    if (hr != 0 || pidl == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(hr);
    try {
      IDPShellFolder desktop;
      hr = SHGetDesktopFolder(out desktop);
      if (hr != 0) throw new System.ComponentModel.Win32Exception(hr);
      var iid = new Guid("000214e4-0000-0000-c000-000000000046");
      IntPtr ppv;
      var arr = new IntPtr[] { pidl };
      hr = desktop.GetUIObjectOf(IntPtr.Zero, 1, arr, ref iid, IntPtr.Zero, out ppv);
      if (hr != 0) throw new System.ComponentModel.Win32Exception(hr);
      var menu = (IDPContextMenu)Marshal.GetObjectForIUnknown(ppv);
      Marshal.Release(ppv);

      IntPtr hMenu = CreatePopupMenu();
      if (hMenu == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
      uint invokeOffset = 0xffffffff;
      var verbs = new List<string>();
      try {
        int res = menu.QueryContextMenu(hMenu, 0, 1, 0x7FFF, CMF_EXTENDEDVERBS | CMF_OPTIMIZEFORINVOKE);
        if (res < 0) throw new System.ComponentModel.Win32Exception(res);
        int count = res & 0xFFFF;
        var buf = Marshal.AllocHGlobal(512);
        try {
          for (uint id = 1; id <= (uint)count; id++) {
            if (menu.GetCommandString(id, GCS_VERBW, IntPtr.Zero, buf, 256) == 0) {
              string name = Marshal.PtrToStringUni(buf) ?? "";
              verbs.Add(name);
              if (name.Equals(verb, StringComparison.OrdinalIgnoreCase)) invokeOffset = id - 1;
            }
          }
        } finally { Marshal.FreeHGlobal(buf); }
      } finally { DestroyMenu(hMenu); }

      var info = new CMINVOKECOMMANDINFOEX();
      info.cbSize = (uint)Marshal.SizeOf(typeof(CMINVOKECOMMANDINFOEX));
      info.fMask = 0x4000 | 0x20000; // CMIC_MASK_UNICODE | CMIC_MASK_ASYNCOK
      IntPtr ansi = Marshal.StringToHGlobalAnsi(verb);
      IntPtr uni = Marshal.StringToHGlobalUni(verb);
      IntPtr pin = IntPtr.Zero;
      var h = GCHandle.Alloc(info, GCHandleType.Pinned);
      try {
        if (invokeOffset != 0xffffffff) {
          info.lpVerb = (IntPtr)invokeOffset; // смещение команды от idCmdFirst
          info.lpVerbW = (IntPtr)invokeOffset;
        } else {
          info.lpVerb = ansi;
          info.lpVerbW = uni;
        }
        info.nShow = 1;
        menu.InvokeCommand(h.AddrOfPinnedObject());
      } finally {
        h.Free();
        Marshal.FreeHGlobal(ansi);
        Marshal.FreeHGlobal(uni);
        if (pin != IntPtr.Zero) Marshal.FreeHGlobal(pin);
      }
      if (invokeOffset == 0xffffffff) {
        throw new Exception("Глагол '" + verb + "' не найден. Есть: " + String.Join(", ", verbs));
      }
    } finally { CoTaskMemFree(pidl); }
  }
}

// Громкость системы через Core Audio (устройство вывода по умолчанию).
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDPAudioEndpointVolume {
  int RegisterControlChangeNotify(IntPtr p);
  int UnregisterControlChangeNotify(IntPtr p);
  int GetChannelCount(out uint n);
  int SetMasterVolumeLevel(float db, ref Guid ctx);
  int SetMasterVolumeLevelScalar(float level, ref Guid ctx);
  int GetMasterVolumeLevel(out float db);
  int GetMasterVolumeLevelScalar(out float level);
  int SetChannelVolumeLevel(uint ch, float db, ref Guid ctx);
  int SetChannelVolumeLevelScalar(uint ch, float level, ref Guid ctx);
  int GetChannelVolumeLevel(uint ch, out float db);
  int GetChannelVolumeLevelScalar(uint ch, out float level);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDPMMDevice {
  int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
}
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDPMMDeviceEnumerator {
  int EnumAudioEndpoints(int flow, int mask, out IntPtr devices);
  int GetDefaultAudioEndpoint(int flow, int role, out IDPMMDevice dev);
}
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class DPMMDeviceEnumerator { }

public static class DPAudio {
  static IDPAudioEndpointVolume Endpoint() {
    var en = (IDPMMDeviceEnumerator)(new DPMMDeviceEnumerator());
    IDPMMDevice dev;
    Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out dev)); // eRender, eMultimedia
    var iid = typeof(IDPAudioEndpointVolume).GUID;
    object o;
    Marshal.ThrowExceptionForHR(dev.Activate(ref iid, 23, IntPtr.Zero, out o)); // CLSCTX_ALL
    return (IDPAudioEndpointVolume)o;
  }
  public static int GetLevel() { float v; Marshal.ThrowExceptionForHR(Endpoint().GetMasterVolumeLevelScalar(out v)); return (int)Math.Round(v * 100); }
  public static bool GetMute() { bool m; Marshal.ThrowExceptionForHR(Endpoint().GetMute(out m)); return m; }
  public static void SetLevel(int pct) {
    var g = Guid.Empty;
    var ep = Endpoint();
    Marshal.ThrowExceptionForHR(ep.SetMasterVolumeLevelScalar(Math.Max(0, Math.Min(100, pct)) / 100f, ref g));
    if (pct > 0) ep.SetMute(false, ref g);
  }
  public static void SetMute(bool m) { var g = Guid.Empty; Marshal.ThrowExceptionForHR(Endpoint().SetMute(m, ref g)); }
}
'@

Add-Type -TypeDefinition $src -Language CSharp
Add-Type -AssemblyName System.Windows.Forms, System.Drawing

# ---- UI Automation: дерево элементов окна и действия по нему — без снимков экрана ----
# Сборки .NET грузятся при первом вызове: на старте помощника это не нужно.
$script:uiaReady = $false
$script:uiMap = @{}   # номер элемента в последнем дереве → AutomationElement
$script:uiSeq = 0
function Init-Uia {
  if ($script:uiaReady) { return }
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
  $refs = @(
    [System.Windows.Automation.AutomationElement].Assembly.Location,
    [System.Windows.Automation.ControlType].Assembly.Location,
    [System.Windows.Rect].Assembly.Location
  )
  # Invoke в отдельном потоке: если кнопка открывает модальное окно, вызов не блокирует помощника.
  Add-Type -TypeDefinition @'
using System;
using System.Threading;
using System.Windows.Automation;
public static class DPUia {
  public static string Invoke(AutomationElement el) {
    string err = null;
    var t = new Thread(delegate() {
      try { ((InvokePattern)el.GetCurrentPattern(InvokePattern.Pattern)).Invoke(); }
      catch (Exception e) { err = e.Message; }
    });
    t.IsBackground = true;
    t.SetApartmentState(ApartmentState.STA);
    t.Start();
    if (!t.Join(2500)) return "invoke";
    if (err != null) throw new Exception(err);
    return "invoke";
  }
}
'@ -ReferencedAssemblies $refs
  $script:uiaReady = $true
}
function Get-UiWindow([string]$title, [long]$hwnd) {
  Init-Uia
  if ($hwnd -ne 0) { return [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd) }
  if ($title) {
    $all = [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
    $first = $null
    foreach ($w in $all) {
      try {
        $n = $w.Current.Name
        if ($n -and $n.IndexOf($title, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
          if (-not $w.Current.IsOffscreen) { return $w }
          if ($null -eq $first) { $first = $w }
        }
      } catch { }
    }
    if ($null -ne $first) { return $first }
    throw "Окно с «$title» не найдено"
  }
  return [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr][DPWin]::Foreground())
}
function Get-UiPatterns($e) {
  $set = @{}
  try { foreach ($p in $e.GetSupportedPatterns()) { $set[$p.ProgrammaticName] = $true } } catch { }
  return $set
}
function Add-UiNode($e, [int]$level, [int]$maxDepth, [int]$maxEls, $lines) {
  if ($script:uiSeq -ge $maxEls) { return }
  $c = $null
  try { $c = $e.Current } catch { return }
  $pats = Get-UiPatterns $e
  $name = ([string]$c.Name) -replace '\s+', ' '
  if ($name.Length -gt 80) { $name = $name.Substring(0, 80) + '…' }
  $aid = [string]$c.AutomationId
  if ($aid.Length -gt 40) { $aid = $aid.Substring(0, 40) }
  $type = ($c.ControlType.ProgrammaticName -replace '^ControlType\.', '')
  $interactive = $pats.ContainsKey('InvokePatternIdentifiers.Pattern') -or $pats.ContainsKey('TogglePatternIdentifiers.Pattern') -or $pats.ContainsKey('ValuePatternIdentifiers.Pattern') -or $pats.ContainsKey('SelectionItemPatternIdentifiers.Pattern') -or $pats.ContainsKey('ExpandCollapsePatternIdentifiers.Pattern') -or $pats.ContainsKey('RangeValuePatternIdentifiers.Pattern')
  $show = ($name -ne '') -or ($aid -ne '') -or $interactive -or ($type -eq 'Document')
  if ($show) {
    $idx = $script:uiSeq
    $script:uiSeq++
    $script:uiMap[$idx] = $e
    $state = @()
    if (-not $c.IsEnabled) { $state += 'disabled' }
    if ($c.IsOffscreen) { $state += 'offscreen' }
    if ($c.HasKeyboardFocus) { $state += 'focused' }
    if ($pats.ContainsKey('TogglePatternIdentifiers.Pattern')) {
      try { $tp = [System.Windows.Automation.TogglePattern]($e.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)); $state += $tp.Current.ToggleState.ToString().ToLower() } catch { }
    }
    if ($pats.ContainsKey('ExpandCollapsePatternIdentifiers.Pattern')) {
      try { $ec = [System.Windows.Automation.ExpandCollapsePattern]($e.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)); if ($ec.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Expanded) { $state += 'expanded' } } catch { }
    }
    $val = ''
    if ($pats.ContainsKey('ValuePatternIdentifiers.Pattern')) {
      try {
        $vp = [System.Windows.Automation.ValuePattern]($e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern))
        if ($vp.Current.IsReadOnly) { $state += 'readonly' }
        if ($vp.Current.IsPassword) { $val = ' = "•••"' }
        else {
          $v = ([string]$vp.Current.Value) -replace '\s+', ' '
          if ($v.Length -gt 100) { $v = $v.Substring(0, 100) + '…' }
          if ($v) { $val = ' = "' + $v.Replace('"', "'") + '"' }
        }
      } catch { }
    }
    $line = ('  ' * $level) + "[$idx] $type"
    if ($name) { $line += ' "' + $name.Replace('"', "'") + '"' }
    if ($aid) { $line += ' #' + $aid }
    if ($state.Count) { $line += ' (' + ($state -join ', ') + ')' }
    $line += $val
    $lines.Add($line)
  }
  if ($level -lt $maxDepth -and $script:uiSeq -lt $maxEls) {
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $child = $null
    try { $child = $walker.GetFirstChild($e) } catch { }
    while ($null -ne $child -and $script:uiSeq -lt $maxEls) {
      Add-UiNode $child ($level + 1) $maxDepth $maxEls $lines
      $next = $null
      try { $next = $walker.GetNextSibling($child) } catch { }
      $child = $next
    }
  }
}
function Get-UiSnapshot($m) {
  Init-Uia
  $title = [string]$m.title
  $hwnd = 0; if ($null -ne $m.hwnd) { $hwnd = [long]$m.hwnd }
  $win = Get-UiWindow $title $hwnd
  $maxDepth = 6; if ($null -ne $m.depth) { $maxDepth = [Math]::Max(1, [Math]::Min(14, [int]$m.depth)) }
  $maxEls = 200; if ($null -ne $m.max) { $maxEls = [Math]::Max(10, [Math]::Min(500, [int]$m.max)) }
  $script:uiMap = @{}
  $script:uiSeq = 0
  $lines = New-Object System.Collections.Generic.List[string]
  $wc = $win.Current
  $proc = ''; try { $proc = [System.Diagnostics.Process]::GetProcessById($wc.ProcessId).ProcessName } catch { }
  $lines.Add("Окно: «$($wc.Name)» ($proc, hwnd=$($wc.NativeWindowHandle))")
  Add-UiNode $win 0 $maxDepth $maxEls $lines
  try {
    $fn = [string][System.Windows.Automation.AutomationElement]::FocusedElement.Current.Name
    if ($fn) { $fn = ($fn -replace '\s+', ' '); if ($fn.Length -gt 80) { $fn = $fn.Substring(0, 80) + '…' }; $lines.Add("Фокус: $fn") }
  } catch { }
  if ($script:uiSeq -ge $maxEls) { $lines.Add("…показаны первые $maxEls элементов — уточни окно или depth/max") }
  return ($lines -join "`n")
}
# Элемент по номеру из последнего дерева или по селектору (title/name/role/id/nth) без него.
function Get-UiElement($m) {
  if ($null -ne $m.index -and "$($m.index)" -ne '') {
    $i = [int]$m.index
    if ($script:uiMap.ContainsKey($i)) { return $script:uiMap[$i] }
    throw "Элемент [$i] не найден в последнем дереве. Сначала вызови ui_tree."
  }
  Init-Uia
  $title = [string]$m.title
  $hwnd = 0; if ($null -ne $m.hwnd) { $hwnd = [long]$m.hwnd }
  $win = Get-UiWindow $title $hwnd
  $name = [string]$m.name
  $role = [string]$m.role
  $aid = [string]$m.aid
  if (-not $name -and -not $role -and -not $aid) { throw 'Укажи index или селектор name/role/id' }
  $all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  $hits = New-Object System.Collections.Generic.List[object]
  foreach ($e in $all) {
    try {
      $c = $e.Current
      $t = ($c.ControlType.ProgrammaticName -replace '^ControlType\.', '')
      if ($role -and $t -ine $role) { continue }
      if ($aid -and $c.AutomationId -ine $aid) { continue }
      if ($name -and ([string]$c.Name).IndexOf($name, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
      $hits.Add($e)
    } catch { }
  }
  if ($hits.Count -eq 0) { throw "Элемент не найден (name='$name', role='$role', aid='$aid')" }
  $visible = @($hits | Where-Object { try { -not $_.Current.IsOffscreen } catch { $false } })
  if ($visible.Count -gt 0) { $hits = $visible }
  if ($name) {
    $exact = @($hits | Where-Object { try { $_.Current.Name -ieq $name } catch { $false } })
    if ($exact.Count -gt 0) { $hits = $exact }
  }
  $nth = 0; if ($null -ne $m.nth) { $nth = [int]$m.nth }
  if ($nth -lt 0 -or $nth -ge $hits.Count) { throw "Найдено $($hits.Count) элементов, nth=$nth вне диапазона" }
  return $hits[$nth]
}
function Get-UiLabel($e) {
  try {
    $c = $e.Current
    $t = ($c.ControlType.ProgrammaticName -replace '^ControlType\.', '')
    $n = ([string]$c.Name) -replace '\s+', ' '
    if ($n.Length -gt 60) { $n = $n.Substring(0, 60) + '…' }
    if ($n) { return "$t «$n»" }
    return $t
  } catch { return 'элемент' }
}
function Invoke-UiClick($m) {
  $e = Get-UiElement $m
  $label = Get-UiLabel $e
  $button = 'left'; if ($m.button) { $button = [string]$m.button }
  $dbl = [bool]$m.double
  $pats = Get-UiPatterns $e
  try {
    if ($pats.ContainsKey('InvokePatternIdentifiers.Pattern')) { $null = [DPUia]::Invoke($e); return "Нажато: $label (InvokePattern)" }
    if ($pats.ContainsKey('TogglePatternIdentifiers.Pattern')) {
      $tp = [System.Windows.Automation.TogglePattern]($e.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern))
      $tp.Toggle(); return "Переключено: $label (TogglePattern)"
    }
    if ($pats.ContainsKey('SelectionItemPatternIdentifiers.Pattern')) {
      $sp = [System.Windows.Automation.SelectionItemPattern]($e.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern))
      $sp.Select(); return "Выбрано: $label (SelectionItemPattern)"
    }
    if ($pats.ContainsKey('ExpandCollapsePatternIdentifiers.Pattern')) {
      $ec = [System.Windows.Automation.ExpandCollapsePattern]($e.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern))
      if ($ec.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Expanded) { $ec.Collapse(); return "Свернуто: $label (ExpandCollapsePattern)" }
      $ec.Expand(); return "Развернуто: $label (ExpandCollapsePattern)"
    }
  } catch { }
  # Запасной путь — клик мышью в центр элемента (если шаблон недоступен или упал).
  $r = $e.Current.BoundingRectangle
  if ($r.IsEmpty -or $r.Width -lt 1 -or $r.Height -lt 1) { throw "Элемент $label не поддерживает программное нажатие и не имеет координат" }
  $x = [int]($r.Left + $r.Width / 2); $y = [int]($r.Top + $r.Height / 2)
  $null = [DPWin]::Click($x, $y, $button, $dbl)
  return "Клик мышью: $label в ($x,$y)"
}
function Set-UiText($m) {
  $e = Get-UiElement $m
  $label = Get-UiLabel $e
  $text = [string]$m.text
  $pats = Get-UiPatterns $e
  if ($pats.ContainsKey('ValuePatternIdentifiers.Pattern')) {
    $vp = [System.Windows.Automation.ValuePattern]($e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern))
    if (-not $vp.Current.IsReadOnly) { $vp.SetValue($text); return "Текст вписан: $label (ValuePattern)" }
  }
  try { $e.SetFocus() } catch { }
  $null = [DPWin]::Keys('ctrl+a')
  $null = [DPWin]::TypeText($text)
  return "Текст напечатан: $label (фокус, Ctrl+A, ввод)"
}
function Set-UiFocus($m) {
  $e = Get-UiElement $m
  $label = Get-UiLabel $e
  try { $e.SetFocus() } catch { $r = $e.Current.BoundingRectangle; if (-not $r.IsEmpty) { $null = [DPWin]::Click([int]($r.Left + $r.Width / 2), [int]($r.Top + $r.Height / 2), 'left', $false) } else { throw } }
  return "Фокус: $label"
}

# ---- Распознавание текста (Windows.Media.Ocr, WinRT). Типы грузим при первом вызове. ----
$script:ocrReady = $false
function Init-Ocr {
  if ($script:ocrReady) { return }
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
  $script:asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  $script:ocrReady = $true
}
function Await-WinRT($op, [Type]$type) {
  $t = $script:asTask.MakeGenericMethod($type).Invoke($null, @($op))
  $null = $t.Wait(-1)
  $t.Result
}
function Get-OcrLangs {
  Init-Ocr
  ,([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })
}
function Invoke-Ocr([string]$path, [string]$lang) {
  Init-Ocr
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($lang))
  if ($null -eq $engine) { throw "Нет языка распознавания: $lang" }
  $file = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
  $stream = Await-WinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $dec = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bmp = Await-WinRT ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = Await-WinRT ($engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
    $lines = @($res.Lines | ForEach-Object { $_.Text })
    @{ text = ($lines -join "`n"); lines = $lines.Count; lang = $lang; max = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension }
  } finally {
    $stream.Dispose()
  }
}
# Закрепить программу на панели задач каноническим глаголом taskbarpin (то же действие, что
# «Закрепить на панели задач» в контекстном меню файла). Если уже закреплена — ничего не делает.
# На Windows 11 22H2+ Microsoft программный вызов блокирует: команда вернёт 'unsupported'.
function Pin-ToTaskbar([string]$path) {
  $full = (Resolve-Path -LiteralPath $path -ErrorAction Stop).Path
  $pinnedDir = [System.IO.Path]::Combine($env:APPDATA, 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar')
  if (Test-Path $pinnedDir) {
    $ws = New-Object -ComObject WScript.Shell
    foreach ($lnk in [System.IO.Directory]::GetFiles($pinnedDir, '*.lnk')) {
      try { if ($ws.CreateShortcut($lnk).TargetPath -ieq $full) { return 'already' } } catch { }
    }
  }
  try {
    [DPWin]::InvokeVerb($full, 'taskbarpin')
    return 'pinned'
  } catch {
    return 'unsupported'
  }
}
# Координаты кликов — в настоящих пикселях экрана, без масштабирования Windows.
[DPWin]::DpiAware()
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $id = $null
  try {
    $m = $line.TrimStart([char]0xFEFF) | ConvertFrom-Json
    $id = $m.id
    $data = switch ($m.cmd) {
      'fg' {
        $h = [DPWin]::Foreground()
        $procId = [DPWin]::Pid($h)
        $exe = [DPWin]::ExePath($procId)
        @{ hwnd = $h; title = [DPWin]::Title($h); pid = $procId; path = $exe;
           desc = [DPWin]::Description($exe); idleMs = [DPWin]::IdleMs() }
      }
      'clipseq' { [DPWin]::ClipSeq() }
      'clipinfo' {
        $procId = [DPWin]::ClipOwnerPid()
        $exe = if ($procId) { [DPWin]::ExePath([uint32]$procId) } else { '' }
        @{ ownerPath = $exe; excluded = [DPWin]::ClipExcluded() }
      }
      'focus' { [DPWin]::Focus([long]$m.hwnd) }
      'type' { [DPWin]::TypeText([string]$m.text) }
      'paste' { [DPWin]::Paste() }
      'pasteclean' { [DPWin]::PasteClean() }
      'mediakey' { [DPWin]::MediaKey([int]$m.vk) }
      'volget' { @{ level = [DPAudio]::GetLevel(); muted = [DPAudio]::GetMute() } }
      'volset' {
        if ($null -ne $m.level) { [DPAudio]::SetLevel([int]$m.level) }
        if ($null -ne $m.muted) { [DPAudio]::SetMute([bool]$m.muted) }
        @{ level = [DPAudio]::GetLevel(); muted = [DPAudio]::GetMute() }
      }
      'click' { [DPWin]::Click([int]$m.x, [int]$m.y, [string]$m.button, [bool]$m.double) }
      'mousemove' { [DPWin]::MoveTo([int]$m.x, [int]$m.y) }
      'mousemoveby' { [DPWin]::MoveBy([int]$m.x, [int]$m.y) }
      'mousebutton' { [DPWin]::MouseButton([string]$m.button, [bool]$m.down) }
      'scroll' { [DPWin]::Scroll([int]$m.x, [int]$m.y, [int]$m.amount) }
      'wheel' { [DPWin]::Wheel([int]$m.amount) }
      'keys' { [DPWin]::Keys([string]$m.keys) }
      'windows' { ,([DPWin]::Windows().ToArray()) }
      'activate' { [DPWin]::Activate([string]$m.title) }
      'uitree' { Get-UiSnapshot $m }
      'uiclick' { Invoke-UiClick $m }
      'uisettext' { Set-UiText $m }
      'uifocus' { Set-UiFocus $m }
      'ocrlangs' { Get-OcrLangs }
      'lscert' {
        # Самоподписанный сертификат для LocalSend (HTTPS): создаётся в памяти, в хранилище Windows не попадает.
        $rsa = [System.Security.Cryptography.RSA]::Create(2048)
        $req = New-Object System.Security.Cryptography.X509Certificates.CertificateRequest('CN=DeskPilot', $rsa, [System.Security.Cryptography.HashAlgorithmName]::SHA256, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
        $c = $req.CreateSelfSigned([DateTimeOffset]::Now.AddDays(-1), [DateTimeOffset]::Now.AddYears(10))
        $fp = -join ([System.Security.Cryptography.SHA256]::Create().ComputeHash($c.RawData) | ForEach-Object { $_.ToString('X2') })
        @{ pfx = [Convert]::ToBase64String($c.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, [string]$m.pass)); fingerprint = $fp }
      }
      'ocr' { Invoke-Ocr ([string]$m.path) ([string]$m.lang) }
      'clipimage' {
        # Картинка из буфера обмена как PNG (base64) или '' — в Electron 45 чтение картинок ненадёжно.
        if ([System.Windows.Forms.Clipboard]::ContainsImage()) {
          $img = [System.Windows.Forms.Clipboard]::GetImage()
          $ms = New-Object System.IO.MemoryStream
          $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
          $img.Dispose()
          [Convert]::ToBase64String($ms.ToArray())
        } else { '' }
      }
      'setclipimage' {
        $img = [System.Drawing.Image]::FromFile([string]$m.path)
        [System.Windows.Forms.Clipboard]::SetImage($img)
        $img.Dispose()
        $true
      }
      'sysproxy' { [DPWin]::SysProxy([bool]$m.enable, [string]$m.server, [string]$m.bypass) }
      'sysproxystate' { [DPWin]::SysProxyState() }
      'taskbarpin' { Pin-ToTaskbar ([string]$m.path) }
      'ping' { 'pong' }
      default { throw "Unknown command: $($m.cmd)" }
    }
    $out = @{ id = $id; ok = $true; data = $data }
  } catch {
    $out = @{ id = $id; ok = $false; error = $_.Exception.Message }
  }
  [Console]::Out.WriteLine(($out | ConvertTo-Json -Compress -Depth 5))
  [Console]::Out.Flush()
}
