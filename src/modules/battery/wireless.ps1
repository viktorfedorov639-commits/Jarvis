# Battery of wireless devices: Windows Bluetooth battery + vendor HID reports.
# Mouse / keyboard / headset / gamepad: level, charging, full, asleep.
# Read-only: nothing is written to the devices. Output: JSON array.
# NOTE: keep this file ASCII-only: Windows PowerShell 5.1 reads .ps1 without BOM as ANSI.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

# --- Bluetooth: what Windows already knows (headsets, BLE mice, gamepads) ---
$BATTERY = '{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2' # DEVPKEY_Bluetooth_Battery
$nodes = Get-PnpDevice -PresentOnly | Where-Object { $_.InstanceId -match '^(BTHENUM|BTHLE|BTHLEDEVICE)\\' }

# Extract the device MAC: it is the LAST 12-hex run in the instance id
# (service GUIDs also contain 12-hex runs like 00805F9B34FB).
function script:BtAddr([string]$id) {
  $m = [regex]::Matches($id, '[0-9A-F]{12}')
  if ($m.Count -eq 0) { return $null }
  return $m[$m.Count - 1].Value
}

# Pass 1: names and audio hints per MAC, so a battery found on a
# "X Hands-Free AG" node is reported with the real device name and type.
$info = @{}
foreach ($d in $nodes) {
  $addr = BtAddr $d.InstanceId
  if (-not $addr) { continue }
  $name = [string]$d.FriendlyName
  $isDevNode = $d.InstanceId -match '^BTHENUM\\DEV_|^BTHLE\\DEV_'
  $audio = $d.Class -in @('AudioEndpoint', 'MEDIA') -or $name -match 'hands-free|a2dp|avrcp'
  if (-not $info.ContainsKey($addr)) { $info[$addr] = @{ name = ''; hasAudio = $false } }
  if ($isDevNode -and $name -notmatch '(?i)hands-free|a2dp|avrcp') { $info[$addr].name = $name.Trim() }
  if ($audio) { $info[$addr].hasAudio = $true }
}

# Pass 2: battery property, attached to the MAC.
$bt = @{}
foreach ($d in $nodes) {
  $addr = BtAddr $d.InstanceId
  if (-not $addr) { continue }
  $b = (Get-PnpDeviceProperty -InstanceId $d.InstanceId -KeyName $BATTERY).Data
  if ($null -eq $b) { continue }
  $name = $info[$addr].name
  if (-not $name) { $name = ([string]$d.FriendlyName) -replace '(?i) (Hands-Free AG|Hands-Free|A2DP|AVRCP)$', '' }
  $kind = 'other'
  if ($d.Class -eq 'Mouse' -or $name -match 'mouse|mx |m[0-9]|g[0-9]{3}|razer|viper|deathadder|shark.*x11|x11') { $kind = 'mouse' }
  elseif ($d.Class -eq 'Keyboard' -or $name -match 'keyboard|keys|kb|cyberlynx|rx ?[0-9]|2\.4g') { $kind = 'keyboard' }
  elseif ($d.Class -in @('AudioEndpoint', 'MEDIA', 'Headphones') -or $name -match 'buds|pods|head|ear|wh-|wf-|jbl|sony|bose|airpods|soundcore|qcy|realme|xiaomi|haylou|arctis|hyperx|shark|attack|l80|neckband|dock') { $kind = 'headphones' }
  elseif ($info[$addr].hasAudio) { $kind = 'headphones' }
  elseif ($d.Class -eq 'Gamepad' -or $name -match 'controller|gamepad|dualsense|dualshock|xbox') { $kind = 'gamepad' }
  if (-not $bt.ContainsKey($addr) -or $bt[$addr].kind -eq 'other') {
    $bt[$addr] = [pscustomobject]@{
      key = "bt:$addr"; name = $name; kind = $kind; level = [int]$b
      charging = $false; full = $false; asleep = $false
      connected = ($d.Status -eq 'OK'); source = 'bluetooth'; detail = 'Windows Bluetooth'
    }
  }
}

# The PnP battery value persists after a classic Bluetooth device disconnects.
# Check the real connection state: a cached 80% must not look like a live reading.
if ($bt.Count -gt 0) {
  try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $btAsTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.IsGenericMethod })[0]
    [Windows.Devices.Bluetooth.BluetoothDevice, Windows.Devices.Bluetooth, ContentType = WindowsRuntime] | Out-Null
    foreach ($a in @($bt.Keys)) {
      $classic = @($nodes | Where-Object { $_.InstanceId -match '^BTHENUM\\' -and (BtAddr $_.InstanceId) -eq $a }).Count -gt 0
      if (-not $classic) { continue }
      $dev = $null
      try {
        $op = [Windows.Devices.Bluetooth.BluetoothDevice]::FromBluetoothAddressAsync([Convert]::ToUInt64($a, 16))
        $task = $btAsTask.MakeGenericMethod([Windows.Devices.Bluetooth.BluetoothDevice]).Invoke($null, @($op))
        $task.Wait()
        $dev = $task.Result
        if ($null -eq $dev -or $dev.ConnectionStatus -ne 'Connected') { $bt.Remove($a) }
      } catch { $bt.Remove($a) } finally { if ($null -ne $dev) { $dev.Dispose() } }
    }
  } catch {}
}

# --- Bluetooth LE: standard Battery Service (0x180F) for BLE keyboards etc. ---
# Windows does not mirror GATT battery into the PnP property, so read it directly.
$gatt = @()
$btleAddrs = @($nodes | Where-Object { $_.InstanceId -match '^BTHLE\\DEV_([0-9A-F]{12})' } | ForEach-Object { $Matches[1] } | Select-Object -Unique)
if ($btleAddrs.Count -gt 0) {
  try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.IsGenericMethod })[0]
    function script:Await-Op($op, [Type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(); $task.Result }
    [Windows.Devices.Bluetooth.BluetoothLEDevice, Windows.Devices.Bluetooth, ContentType = WindowsRuntime] | Out-Null
    [Windows.Devices.Bluetooth.BluetoothCacheMode, Windows.Devices.Bluetooth, ContentType = WindowsRuntime] | Out-Null
    [Windows.Devices.Bluetooth.GenericAttributeProfile.GattCharacteristic, Windows.Devices.Bluetooth.GenericAttributeProfile, ContentType = WindowsRuntime] | Out-Null
    [Windows.Devices.Bluetooth.GenericAttributeProfile.GattDeviceServicesResult, Windows.Devices.Bluetooth.GenericAttributeProfile, ContentType = WindowsRuntime] | Out-Null
    [Windows.Devices.Bluetooth.GenericAttributeProfile.GattCharacteristicsResult, Windows.Devices.Bluetooth.GenericAttributeProfile, ContentType = WindowsRuntime] | Out-Null
    [Windows.Devices.Bluetooth.GenericAttributeProfile.GattReadResult, Windows.Devices.Bluetooth.GenericAttributeProfile, ContentType = WindowsRuntime] | Out-Null
    [Windows.Storage.Streams.IBuffer, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null
    $toArray = [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions].GetMethod('ToArray', [Type[]]@([Windows.Storage.Streams.IBuffer]))
    $svcGuid = [Guid]'0000180F-0000-1000-8000-00805F9B34FB'
    $chGuid = [Guid]'00002A19-0000-1000-8000-00805F9B34FB'
    $uncached = [Windows.Devices.Bluetooth.BluetoothCacheMode]::Uncached
    foreach ($a in $btleAddrs) {
      if ($bt.ContainsKey($a)) { continue } # battery already reported by Windows
      $dev = $null
      try {
        $dev = Await-Op ([Windows.Devices.Bluetooth.BluetoothLEDevice]::FromBluetoothAddressAsync([Convert]::ToUInt64($a, 16))) ([Windows.Devices.Bluetooth.BluetoothLEDevice])
        if ($null -eq $dev) { continue }
        # Cached GATT calls happily return the last value even while the device is off.
        $svcRes = Await-Op ($dev.GetGattServicesForUuidAsync($svcGuid, $uncached)) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattDeviceServicesResult])
        if ($svcRes.Status -ne 'Success' -or $svcRes.Services.Count -eq 0) { continue }
        $chRes = Await-Op ($svcRes.Services[0].GetCharacteristicsForUuidAsync($chGuid, $uncached)) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattCharacteristicsResult])
        if ($chRes.Status -ne 'Success' -or $chRes.Characteristics.Count -eq 0) { continue }
        $r = Await-Op ($chRes.Characteristics[0].ReadValueAsync($uncached)) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattReadResult])
        if ($r.Status -ne 'Success') { continue }
        $bytes = $toArray.Invoke($null, @($r.Value))
        if ($bytes.Length -lt 1) { continue }
        $name = $info[$a].name; if (-not $name) { $name = [string]$dev.Name }
        $kind = 'other'
        if ($name -match 'keyboard|keys|kb|cyberlynx|rx ?[0-9]|2\.4g') { $kind = 'keyboard' }
        elseif ($name -match 'mouse') { $kind = 'mouse' }
        elseif ($name -match 'head|buds|ear|speaker') { $kind = 'headphones' }
        if ($kind -eq 'other') {
          # Fallback: vendor id from the BTHLE instance id (VID&0xxxxx, 6 hex digits).
          $vidKind = @{ '023554' = 'keyboard'; '0001D57' = 'mouse' }
          $n = @($nodes | Where-Object { $_.InstanceId -match $a -and $_.InstanceId -match 'VID&([0-9A-F]{6})' })[0]
          if ($n -and $n.InstanceId -match 'VID&([0-9A-F]{6})' -and $vidKind.ContainsKey($Matches[1])) { $kind = $vidKind[$Matches[1]] }
        }
        if ($kind -eq 'other') {
          # Appearance characteristic (0x2A01): 0x3C1 keyboard, 0x3C2 mouse (LE: 0x40C1/0x40C2).
          try {
            $dis = Await-Op ($dev.GetGattServicesForUuidAsync([Guid]'0000180A-0000-1000-8000-00805F9B34FB')) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattDeviceServicesResult])
            if ($dis.Status -eq 'Success' -and $dis.Services.Count -gt 0) {
              $aic = Await-Op ($dis.Services[0].GetCharacteristicsForUuidAsync([Guid]'00002A01-0000-1000-8000-00805F9B34FB')) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattCharacteristicsResult])
              if ($aic.Status -eq 'Success' -and $aic.Characteristics.Count -gt 0) {
                $ar = Await-Op ($aic.Characteristics[0].ReadValueAsync()) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattReadResult])
                if ($ar.Status -eq 'Success') {
                  $ab = $toArray.Invoke($null, @($ar.Value))
                  if ($ab.Length -ge 2) { $ap = $ab[0] -bor ($ab[1] -shl 8) }
                  if ($ap -eq 0x3C1 -or $ap -eq 0x40C1) { $kind = 'keyboard' }
                  elseif ($ap -eq 0x3C2 -or $ap -eq 0x40C2) { $kind = 'mouse' }
                }
              }
            }
          } catch {}
        }
        $gatt += [pscustomobject]@{
          key = "btle:$a"; name = ([string]$name).Trim(); kind = $kind; level = [int]$bytes[0]
          charging = $false; full = ([int]$bytes[0] -ge 100); asleep = $false
          connected = $true; source = 'BLE GATT'; detail = 'Bluetooth LE Battery Service'
        }
      } catch {} finally { if ($null -ne $dev) { $dev.Dispose() } }
    }
  } catch {}
}

# --- HID: vendor protocols (Logitech HID++ 2.0, Sony DualSense, Attack Shark) ---
# Compilation of C# via Add-Type is expensive (~1-4 s), so we skip it when
# there is no supported HID device on the machine.
$hid = @()
$hidNames = @(Get-PnpDevice -PresentOnly -Class HIDClass -ErrorAction SilentlyContinue | ForEach-Object { [string]$_.FriendlyName })
# Компилируем C#-часть только когда это может дать результат: вендорские VID (Logitech/Sony/Attack Shark)
# ИЛИ в HID-устройствах есть имя приёмника интересующего нас бренда (RX75, L80, X11, док) — иначе 1-4 с на каждый опрос впустую.
$nameRe = 'shark|attack|cyberlynx|rx\d*|x11|dock|2\.4g|battery|wireless'
$nameHit = @($hidNames | Where-Object { $_ -match $nameRe }).Count -gt 0
$needHid = @(Get-PnpDevice -PresentOnly -Class HIDClass -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -match 'VID_046D|VID_054C|VID_1D57' -or $_.FriendlyName -match $nameRe }).Count -gt 0
if ($needHid) {
try {
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public class HidDeviceInfo {
  public string key { get; set; }
  public string name { get; set; }
  public string kind { get; set; }
  public int? level { get; set; }
  public bool charging { get; set; }
  public bool full { get; set; }
  public bool asleep { get; set; }
  public bool connected { get; set; }
  public string source { get; set; }
  public string detail { get; set; }
}

public static class HidBattery {
  const int DIGCF_PRESENT = 0x02;
  const int DIGCF_DEVICEINTERFACE = 0x10;
  const uint GENERIC_READ = 0x80000000;
  const uint GENERIC_WRITE = 0x40000000;
  const uint FILE_SHARE_READ = 1;
  const uint FILE_SHARE_WRITE = 2;
  const uint OPEN_EXISTING = 3;
  const uint FILE_FLAG_OVERLAPPED = 0x40000000;
  static readonly IntPtr INVALID = new IntPtr(-1);

  [StructLayout(LayoutKind.Sequential)]
  struct OVERLAPPED {
    public IntPtr Internal;
    public IntPtr InternalHigh;
    public uint Offset;
    public uint OffsetHigh;
    public IntPtr hEvent;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct SP_DEVICE_INTERFACE_DATA {
    public int cbSize;
    public Guid InterfaceClassGuid;
    public int Flags;
    public IntPtr Reserved;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct HIDD_ATTRIBUTES {
    public int Size;
    public ushort VendorID;
    public ushort ProductID;
    public ushort VersionNumber;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct HIDP_CAPS {
    public ushort Usage;
    public ushort UsagePage;
    public ushort InputReportByteLength;
    public ushort OutputReportByteLength;
    public ushort FeatureReportByteLength;
    [MarshalAs(UnmanagedType.ByValArray, SizeConst = 17)] public ushort[] Reserved;
    public ushort NumberLinkCollectionNodes;
    public ushort NumberInputButtonCaps;
    public ushort NumberInputValueCaps;
    public ushort NumberInputDataIndices;
    public ushort NumberOutputButtonCaps;
    public ushort NumberOutputValueCaps;
    public ushort NumberOutputDataIndices;
    public ushort NumberFeatureButtonCaps;
    public ushort NumberFeatureValueCaps;
    public ushort NumberFeatureDataIndices;
  }

  [DllImport("hid.dll")] static extern void HidD_GetHidGuid(out Guid guid);
  [DllImport("hid.dll")] static extern bool HidD_GetAttributes(IntPtr h, ref HIDD_ATTRIBUTES a);
  [DllImport("hid.dll", CharSet = CharSet.Unicode)] static extern bool HidD_GetProductString(IntPtr h, StringBuilder b, int len);
  [DllImport("hid.dll", CharSet = CharSet.Unicode)] static extern bool HidD_GetSerialNumberString(IntPtr h, StringBuilder b, int len);
  [DllImport("hid.dll")] static extern bool HidD_GetInputReport(IntPtr h, byte[] buf, int len);
  [DllImport("hid.dll")] static extern int HidP_GetValueCaps(ushort reportType, IntPtr caps, ref ushort len, IntPtr preparsed);
  [DllImport("hid.dll")] static extern int HidP_GetUsageValue(ushort reportType, ushort usagePage, ushort linkCollection, ushort usage, out uint value, IntPtr preparsed, byte[] report, int reportLength);
  [DllImport("hid.dll")] static extern bool HidD_GetPreparsedData(IntPtr h, out IntPtr data);
  [DllImport("hid.dll")] static extern bool HidD_FreePreparsedData(IntPtr data);
  [DllImport("hid.dll")] static extern int HidP_GetCaps(IntPtr data, ref HIDP_CAPS caps);

  [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr SetupDiGetClassDevs(ref Guid guid, IntPtr enumerator, IntPtr parent, int flags);
  [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool SetupDiEnumDeviceInterfaces(IntPtr set, IntPtr info, ref Guid guid, int index, ref SP_DEVICE_INTERFACE_DATA data);
  [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr set, ref SP_DEVICE_INTERFACE_DATA data, IntPtr detail, int size, out int needed, IntPtr info);
  [DllImport("setupapi.dll")] static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr security, uint create, int flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateEvent(IntPtr attrs, bool manualReset, bool initialState, IntPtr name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetOverlappedResult(IntPtr h, ref OVERLAPPED ov, out int transferred, bool wait);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CancelIoEx(IntPtr h, ref OVERLAPPED ov);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadFile(IntPtr h, byte[] buf, int len, out int read, ref OVERLAPPED ov);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool WriteFile(IntPtr h, byte[] buf, int len, out int written, ref OVERLAPPED ov);

  // Overlapped I/O with a clean timeout: the old thread-based ReadTimeout left one blocked
  // ReadFile thread per timeout, so the periodic dongle telemetry was swallowed by stale
  // threads and the device looked silent. Now every read is cancelled before the buffer dies.
  static byte[] ReadTimeout(IntPtr h, int len, int ms) {
    if (len <= 0) len = 64;
    byte[] buf = new byte[len];
    IntPtr ev = CreateEvent(IntPtr.Zero, true, false, IntPtr.Zero);
    if (ev == IntPtr.Zero) return null;
    try {
      OVERLAPPED ov = new OVERLAPPED();
      ov.hEvent = ev;
      int got = 0;
      bool ok = ReadFile(h, buf, len, out got, ref ov);
      if (!ok) {
        if (Marshal.GetLastWin32Error() != 997) return null; // ERROR_IO_PENDING
        if (WaitForSingleObject(ev, (uint)Math.Max(0, ms)) != 0) {
          CancelIoEx(h, ref ov);
          WaitForSingleObject(ev, 1000); // wait until the cancelled read stops touching buf/ov
          return null;
        }
        if (!GetOverlappedResult(h, ref ov, out got, false)) return null;
      }
      if (got <= 0) return null;
      byte[] res = new byte[got];
      Array.Copy(buf, res, got);
      return res;
    } finally { CloseHandle(ev); }
  }

  static bool Write(IntPtr h, byte[] data) {
    IntPtr ev = CreateEvent(IntPtr.Zero, true, false, IntPtr.Zero);
    if (ev == IntPtr.Zero) return false;
    try {
      OVERLAPPED ov = new OVERLAPPED();
      ov.hEvent = ev;
      int written = 0;
      bool ok = WriteFile(h, data, data.Length, out written, ref ov);
      if (!ok) {
        if (Marshal.GetLastWin32Error() != 997) return false;
        if (WaitForSingleObject(ev, 500) != 0) { CancelIoEx(h, ref ov); WaitForSingleObject(ev, 500); return false; }
        if (!GetOverlappedResult(h, ref ov, out written, false)) return false;
      }
      return written == data.Length;
    } finally { CloseHandle(ev); }
  }

  static bool EnvYes(string v){ return string.Equals(Environment.GetEnvironmentVariable(v),"1",StringComparison.OrdinalIgnoreCase); }
  static void LogHid(string m){ if(!EnvYes("DP_BATTERY_LOG")) return; try{ string p=Path.Combine(Path.GetTempPath(),"dp_battery_hid.log"); File.AppendAllText(p, DateTime.Now.ToString("o")+" "+m+"\n"); }catch{} }

  static string Product(IntPtr h) {
    StringBuilder sb = new StringBuilder(256);
    HidD_GetProductString(h, sb, sb.Capacity * 2);
    string s = sb.ToString().Trim();
    if (s.Length == 0) {
      HidD_GetSerialNumberString(h, sb, sb.Capacity * 2);
      s = sb.ToString().Trim();
    }
    return s;
  }

  static string KindOf(string name, int usage) {
    string n = (name ?? "").ToLowerInvariant();
    if (usage == 2 || n.Contains("mouse") || n.Contains("x11") || n.Contains("attack")) return "mouse";
    if (usage == 6 || n.Contains("keyboard") || n.Contains("keys") || n.Contains("cyberlynx") || n.Contains("rx")) return "keyboard";
    if (usage == 5 || n.Contains("controller") || n.Contains("gamepad") || n.Contains("dualsense") || n.Contains("xbox")) return "gamepad";
    if (n.Contains("head") || n.Contains("buds") || n.Contains("ear") || n.Contains("arctis") || n.Contains("g533") || n.Contains("g535") || n.Contains("g733") || n.Contains("g935") || n.Contains("shark") || n.Contains("l80") || n.Contains("neckband") || n.Contains("dock")) return "headphones";
    return "other";
  }

  static byte[] Request(bool longReport, int outputLen, int dev, int feat, int fn) {
    int len = longReport ? Math.Max(20, outputLen) : Math.Max(7, outputLen);
    byte[] b = new byte[len];
    b[0] = (byte)(longReport ? 0x11 : 0x10);
    b[1] = (byte)dev;
    b[2] = (byte)feat;
    b[3] = (byte)(((fn & 0x0F) << 4) | 0x0F); // function (high nibble) | software id 0x0F
    return b;
  }

  static int HidppFeature(IntPtr h, bool longReport, int outputLen, int inputLen, int dev, int feature) {
    byte[] req = Request(longReport, outputLen, dev, 0x00, 0x00);
    req[4] = (byte)(feature & 0xFF);
    req[5] = (byte)((feature >> 8) & 0xFF);
    for (int attempt = 0; attempt < 3; attempt++) {
      if (!Write(h, req)) return -1;
      byte[] r = ReadTimeout(h, inputLen, 350);
      if (r == null) return -1;
      if (r.Length < 5) continue;
      if (r[0] != (longReport ? 0x11 : 0x10) || r[1] != dev || r[2] != 0x00) continue;
      if ((r[3] >> 4) != 0x00) continue;
      return r[4];
    }
    return -1;
  }

  // HID++ 2.0: 0x1000 BATTERY_STATUS (fn 0x00) or 0x1004 UNIFIED_BATTERY (fn 0x10).
  // Response: level, next/levelCode, status. Status: 0 discharging, 1 charging, 2 almost full,
  // 3 full, 4 slow charge, 5 invalid, 6 thermal error.
  static bool Logitech(IntPtr h, int outputLen, int inputLen, out int level, out int status) {
    level = -1; status = -1;
    bool longReport = outputLen >= 20;
    int[] indexes = new int[] { 0xFF, 1, 2, 3, 4, 5, 6, 0 };
    int[] features = new int[] { 0x1000, 0x1004 };
    foreach (int dev in indexes) {
      foreach (int feature in features) {
        int featIdx = HidppFeature(h, longReport, outputLen, inputLen, dev, feature);
        if (featIdx <= 0) continue;
        int fn = 0x00; // BATTERY_STATUS and UNIFIED_BATTERY read with function 0x00
        byte[] req = Request(longReport, outputLen, dev, featIdx, fn);
        for (int attempt = 0; attempt < 4; attempt++) {
          if (!Write(h, req)) break;
          byte[] r = ReadTimeout(h, inputLen, 350);
          if (r == null) break;
          if (r.Length < 7) continue;
          if (r[0] != (longReport ? 0x11 : 0x10) || r[1] != dev || r[2] != featIdx) continue;
          if ((r[3] >> 4) != fn) continue;
          if (feature == 0x1000) {
            level = r[4];
            status = r[6];
          } else {
            // UNIFIED_BATTERY: discharge percent, approximation code, status.
            level = r[4];
            int code = r[5];
            if (level == 0 && code > 0) level = code == 8 ? 90 : code == 4 ? 50 : code == 2 ? 20 : 5;
            status = r[6];
          }
          if (level >= 0 && level <= 100) return true;
        }
      }
    }
    return false;
  }

  // Attack Shark X11 (Beken/PixArt): battery telemetry arrives unsolicited as
  // input report [0x03, sub, 0x40, state, level] on the 5-byte vendor collection.
  // sub 0x10: level 0..10 -> percent*10; sub 0x55 (newer firmware): direct percent.
  // state: 1 discharging, 2 charging, 3 full. A sleeping mouse stays silent.
  static bool AttackShark(IntPtr h, int inputLen, out int level, out int status) {
    level = -1; status = 0;
    if (inputLen < 5) return false;
    // While the mouse is awake or lightly sleeping the dongle repeats its telemetry
    // every ~4 s (observed: 03 55 40 01 64); in deep sleep it goes silent. A 7 s
    // overlapped read window catches the periodic packets without blocking forever.
    int start = Environment.TickCount;
    while (unchecked(Environment.TickCount - start) < 7000) {
      int rem = 7000 - unchecked(Environment.TickCount - start);
      if (rem <= 0) break;
      byte[] r = ReadTimeout(h, inputLen, Math.Min(rem, 1200));
      if (r == null) continue;
      if (r.Length >= 5 && r[0] == 0x03 && r[2] == 0x40) {
        status = r[3];
        // Device id 0x10 (older firmware): level 0..10 -> percent*10.
        // Device id 0x55 (X11): direct percentage byte.
        level = r[1] == 0x10 ? Math.Min((int)r[4] * 10, 100) : Math.Min((int)r[4], 100);
        return true;
      }
    }
    return false;
  }

  // Stable 8-hex id of the physical HID device (same for all its collections, no
  // dependence on per-process string.GetHashCode): instance "7&13836019&0&0002" -> "7&13836019&0".
  static string StableId(string path) {
    string p = path ?? "";
    int g = p.LastIndexOf('#'); if (g > 0) p = p.Substring(0, g);
    int s = p.LastIndexOf('#'); string inst = s >= 0 ? p.Substring(s + 1) : p;
    int a = inst.LastIndexOf('&'); if (a > 0) inst = inst.Substring(0, a);
    uint h = 2166136261;
    foreach (char c in inst.ToLowerInvariant()) { h ^= (byte)c; h *= 16777619; }
    return h.ToString("X8");
  }

  // Generic HID «Battery» usage page (0x85): многие 2.4G-приёмники (клавиатуры/наушники/мыши)
  // отдают заряд через value caps (UsagePage 0x85, значения 0..100), как Windows сам показывает заряд.
  // Сырой байт-скан — только под диагностикой DP_BATTERY_GENERIC_ALL (иначе 1..100-байт в отчёте
  // любого HID даёт мусор вроде «level 1» для приёмника без батареи). nameHit по вендор-именам донглов.
  static bool TokenHit(string s) {
    string n = (s ?? "").ToLowerInvariant();
    return n.IndexOf("shark", StringComparison.Ordinal) >= 0 || n.IndexOf("attack", StringComparison.Ordinal) >= 0
      || n.IndexOf("cyberlynx", StringComparison.Ordinal) >= 0 || n.IndexOf("rx", StringComparison.Ordinal) >= 0
      || n.IndexOf("x11", StringComparison.Ordinal) >= 0 || n.IndexOf("dock", StringComparison.Ordinal) >= 0
      || n.IndexOf("2.4g", StringComparison.Ordinal) >= 0 || n.IndexOf("battery", StringComparison.Ordinal) >= 0
      || n.IndexOf("wireless", StringComparison.Ordinal) >= 0 || n.IndexOf("head", StringComparison.Ordinal) >= 0
      || n.IndexOf("l80", StringComparison.Ordinal) >= 0;
  }
  static bool GenericBattery(IntPtr h, int inputLen, IntPtr prep, string name, out int level, out int status) {
    level = -1; status = 0;
    if (inputLen <= 0 || prep == IntPtr.Zero) return false;
    bool forced = EnvYes("DP_BATTERY_GENERIC_ALL");
    byte[] rep = null;
    try {
      rep = new byte[Math.Max(inputLen, 64)];
      if (!HidD_GetInputReport(h, rep, rep.Length)) rep = null;
    } catch { rep = null; }
    bool hit = false;
    ushort vlen = 0;
    if (rep != null && HidP_GetValueCaps(0, IntPtr.Zero, ref vlen, prep) == 0 && vlen > 0) {
      int stride = 128;
      IntPtr vp = Marshal.AllocHGlobal(vlen * stride);
      try {
        if (HidP_GetValueCaps(0, vp, ref vlen, prep) == 0) {
          for (int i = 0; i < vlen && !hit; i++) {
            int off = i * stride;
            ushort up = (ushort)Marshal.ReadInt16(vp, off);
            if (up != 0x85 && up != 0x84) continue;
            for (uint u = 0x2A; u >= 0x01 && !hit; u = (u == 0x2A) ? 100 : u - 1) {
              uint v = 0;
              if (HidP_GetUsageValue(0, up, 0, (ushort)u, out v, prep, rep, rep.Length) == 0 && v <= 100 && v >= 0) { level = (int)v; status = 0; hit = true; }
            }
          }
        }
      } finally { Marshal.FreeHGlobal(vp); }
    }
    if (!hit && forced && rep != null) {
      for (int i = 0; i < rep.Length && !hit; i++) { int v = rep[i]; if (v >= 1 && v <= 100) { level = v; hit = true; } }
    }
    return hit;
  }

  // DualSense: input report 0x31 (Bluetooth) / 0x01 (USB), battery in byte 53.
  static bool Sony(IntPtr h, int inputLen, out int level, out int status) {
    level = -1; status = -1;
    for (int attempt = 0; attempt < 6; attempt++) {
      byte[] r = ReadTimeout(h, inputLen, 400);
      if (r == null) return false;
      if (r.Length < 54) continue;
      if (r[0] != 0x31 && r[0] != 0x01) continue;
      int b = r[53];
      int lv = Math.Min((b & 0x0F) * 10 + 5, 100);
      int st = (b >> 4) & 0x0F;
      level = lv; status = st;
      return true;
    }
    return false;
  }

  public static HidDeviceInfo[] Read() {
    List<HidDeviceInfo> list = new List<HidDeviceInfo>();
    HashSet<string> keys = new HashSet<string>();
    Guid guid;
    HidD_GetHidGuid(out guid);
    IntPtr set = SetupDiGetClassDevs(ref guid, IntPtr.Zero, IntPtr.Zero, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
    if (set == INVALID) return list.ToArray();
    IntPtr prep = IntPtr.Zero;
    try {
      SP_DEVICE_INTERFACE_DATA did = new SP_DEVICE_INTERFACE_DATA();
      did.cbSize = Marshal.SizeOf(typeof(SP_DEVICE_INTERFACE_DATA));
      for (int i = 0; SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref guid, i, ref did); i++) {
        int needed = 0;
        SetupDiGetDeviceInterfaceDetail(set, ref did, IntPtr.Zero, 0, out needed, IntPtr.Zero);
        if (needed <= 0) continue;
        IntPtr buf = Marshal.AllocHGlobal(needed);
        try {
          Marshal.WriteInt32(buf, IntPtr.Size == 8 ? 8 : 6);
          if (!SetupDiGetDeviceInterfaceDetail(set, ref did, buf, needed, out needed, IntPtr.Zero)) continue;
          string path = Marshal.PtrToStringUni(new IntPtr(buf.ToInt64() + 4));
          if (String.IsNullOrEmpty(path)) continue;

          IntPtr h = CreateFile(path, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, (int)FILE_FLAG_OVERLAPPED, IntPtr.Zero);
          // Some Sony/gamepad interfaces are read-only; they do not need HID++ writes.
          if (h == INVALID) h = CreateFile(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, (int)FILE_FLAG_OVERLAPPED, IntPtr.Zero);
          if (h == INVALID) continue;
          try {
            HIDD_ATTRIBUTES attr = new HIDD_ATTRIBUTES();
            attr.Size = Marshal.SizeOf(typeof(HIDD_ATTRIBUTES));
            if (!HidD_GetAttributes(h, ref attr)) continue;
            if (!HidD_GetPreparsedData(h, out prep)) continue;
            HIDP_CAPS caps = new HIDP_CAPS();
            caps.Reserved = new ushort[17];
            HidP_GetCaps(prep, ref caps);
            if (caps.InputReportByteLength == 0) continue;

            string name = Product(h);
            LogHid("dev vid=" + attr.VendorID.ToString("X4") + ":" + attr.ProductID.ToString("X4") + " name='" + name + "' usage=" + caps.UsagePage.ToString("X4") + " inlen=" + caps.InputReportByteLength + " outlen=" + caps.OutputReportByteLength);
            int level = -1, status = -1;
            bool ok = false;
            bool sharkPresent = false;
            string source = "";
            if (attr.VendorID == 0x046D && caps.OutputReportByteLength >= 7) {
              ok = Logitech(h, caps.OutputReportByteLength, caps.InputReportByteLength, out level, out status);
              source = "Logitech HID++";
            } else if (attr.VendorID == 0x054C && caps.InputReportByteLength >= 54) {
              ok = Sony(h, caps.InputReportByteLength, out level, out status);
              source = "Sony HID";
            } else if (attr.VendorID == 0x1D57 && caps.InputReportByteLength >= 5) {
              // Wireless receiver FA60 / wired FA61: listen for telemetry.
              ok = AttackShark(h, caps.InputReportByteLength, out level, out status);
              source = "Attack Shark HID";
              sharkPresent = true;
            }
            if (!ok) {
              string nl = (name ?? "").ToLowerInvariant();
              bool nameHit = nl.IndexOf("shark", StringComparison.Ordinal) >= 0 || nl.IndexOf("attack", StringComparison.Ordinal) >= 0
                || nl.IndexOf("cyberlynx", StringComparison.Ordinal) >= 0 || nl.IndexOf("rx", StringComparison.Ordinal) >= 0
                || nl.IndexOf("x11", StringComparison.Ordinal) >= 0 || nl.IndexOf("dock", StringComparison.Ordinal) >= 0
                || nl.IndexOf("2.4g", StringComparison.Ordinal) >= 0 || nl.IndexOf("battery", StringComparison.Ordinal) >= 0
                || nl.IndexOf("wireless", StringComparison.Ordinal) >= 0;
              if (caps.UsagePage == 0x85 || nameHit || EnvYes("DP_BATTERY_GENERIC_ALL")) {
                LogHid("generic-try vid=" + attr.VendorID.ToString("X4") + ":" + attr.ProductID.ToString("X4") + " name='" + name + "' usage=" + caps.UsagePage.ToString("X4") + " inlen=" + caps.InputReportByteLength);
                ok = GenericBattery(h, caps.InputReportByteLength, prep, name, out level, out status);
                if (ok) LogHid("generic-ok vid=" + attr.VendorID.ToString("X4") + ":" + attr.ProductID.ToString("X4") + " level=" + level);
              }
              if (ok && source.Length == 0) { source = "HID battery"; }
            }
            // Diagnostics for vendor receivers (RX75/L80/second X11): listen to their raw input
            // reports while the user moves the device to learn the battery packet. Only with DP_BATTERY_RAW=1.
            if (!ok && EnvYes("DP_BATTERY_RAW") && caps.InputReportByteLength >= 2 && caps.InputReportByteLength <= 64) {
              string tag = attr.VendorID.ToString("X4") + ":" + attr.ProductID.ToString("X4") + "/" + caps.UsagePage.ToString("X4");
              int rs = Environment.TickCount;
              while (unchecked(Environment.TickCount - rs) < 4000) {
                byte[] rr = ReadTimeout(h, caps.InputReportByteLength, 500);
                if (rr != null) LogHid("raw " + tag + " len=" + rr.Length + " " + BitConverter.ToString(rr).Replace("-", " "));
              }
            }
            // A present Attack Shark receiver is reported even when its telemetry did not
            // arrive this round: merge() then shows it as asleep with the last known value
            // instead of keeping a separate ghost row from an older key.
            if (!ok && !sharkPresent) continue;
            string sid = StableId(path);
            HidDeviceInfo d = new HidDeviceInfo();
            d.key = "hid:" + attr.VendorID.ToString("X4") + ":" + attr.ProductID.ToString("X4") + ":" + (name.Length > 0 ? name : sid);
            d.name = name.Length > 0 ? name : "Wireless device";
            if (sharkPresent) {
              d.key = "hid:1D57:" + attr.ProductID.ToString("X4") + ":d:" + sid;
              d.name = "Attack Shark X11 (" + sid.Substring(0, 4) + ")";
            }
            if (keys.Contains(d.key)) continue;
            keys.Add(d.key);
            d.kind = KindOf(name, caps.Usage);
            if (sharkPresent) d.kind = "mouse";
            d.source = source;
            d.detail = source;
            d.connected = true;
            if (!ok || level < 0) {
              LogHid("present-no-battery vid=" + attr.VendorID.ToString("X4") + ":" + attr.ProductID.ToString("X4") + " key=" + d.key);
              d.level = null;
              d.asleep = true;
              list.Add(d);
              continue;
            }
            d.level = level;
            if (source == "Sony HID") {
              // DualSense: 0 discharging, 1 charging, 2 full, 0xB not charging, 0xF error.
              d.full = status == 2;
              d.charging = status == 1;
            } else if (source == "Attack Shark HID") {
              // 1 discharging, 2 charging, 3 full.
              d.full = status == 3;
              d.charging = !d.full && status == 2;
            } else {
              // Logitech HID++: 0 discharging, 1 charging, 2 almost full, 3 full, 4 slow charge.
              d.full = status == 3 || (level >= 100 && status == 1);
              d.charging = !d.full && (status == 1 || status == 2 || status == 4);
            }
            d.asleep = false;
            if (source == "HID battery") { d.full = false; d.charging = false; }
            list.Add(d);
          } catch (Exception) { /* один приёмник упал — пропускаем устройство, остальные HID опрашиваем */ }
            finally { if (prep != IntPtr.Zero) { HidD_FreePreparsedData(prep); prep = IntPtr.Zero; } CloseHandle(h); }
        } finally { Marshal.FreeHGlobal(buf); }
      }
    } finally { SetupDiDestroyDeviceInfoList(set); }
    return list.ToArray();
  }
}
'@
  $hid = @([HidBattery]::Read())
} catch {
  # No rights or no HID driver: the Bluetooth part is still reported.
}
} # if needHid

$all = @($bt.Values) + @($gatt) + @($hid)
ConvertTo-Json -InputObject @($all) -Compress -Depth 5
