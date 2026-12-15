# RestroBill printer check
# Started by printer-check.bat. Lists the printers and COM ports on this PC, can send a small test page,
# and writes a plain-English result file on the Desktop. It changes nothing on the PC.

$ErrorActionPreference = 'Continue'
$resultFile = Join-Path ([Environment]::GetFolderPath('Desktop')) 'printer-check-result.txt'
$log = New-Object System.Collections.Generic.List[string]
function Say([string]$text) { Write-Host $text; $script:log.Add($text) }
function Ask([string]$question) { $a = Read-Host $question; $script:log.Add("$question -> $a"); return $a }

Say "RestroBill printer check  -  $(Get-Date -Format 'yyyy-MM-dd HH:mm')"
Say "Computer: $env:COMPUTERNAME"
Say "Windows : $([Environment]::OSVersion.VersionString)"
Say ""

# ---------- 1. Printers installed in Windows ----------
Say "STEP 1: Printers installed in Windows"
$printers = @()
try { $printers = @(Get-Printer -ErrorAction Stop) } catch { Say "  Could not read the printer list: $($_.Exception.Message)" }
if ($printers.Count -eq 0) {
  Say "  No printers found. Install your printer first: Windows Settings > Printers & scanners > Add."
} else {
  $i = 1
  foreach ($p in $printers) { Say ("  [{0}] {1}   (port: {2}, driver: {3}, status: {4})" -f $i, $p.Name, $p.PortName, $p.DriverName, $p.PrinterStatus); $i++ }
}
Say ""

# ---------- 2. COM ports ----------
Say "STEP 2: COM ports (USB-serial and Bluetooth printers)"
$comNames = @{}
try {
  Get-CimInstance Win32_PnPEntity -Filter "Name like '%(COM%'" | ForEach-Object {
    if ($_.Name -match '\((COM\d+)\)') { $comNames[$Matches[1]] = $_.Name }
  }
} catch { }
$ports = @()
try { $ports = @([System.IO.Ports.SerialPort]::GetPortNames()) } catch { }
if ($ports.Count -eq 0) {
  Say "  No COM ports found. For a Bluetooth printer: pair it first (Windows Settings > Bluetooth & devices)."
} else {
  foreach ($c in $ports) { $n = if ($comNames[$c]) { $comNames[$c] } else { $c }; Say "  $c   $n" }
}
Say ""

# ---------- test page ----------
function New-TestBytes {
  $b = New-Object System.Collections.Generic.List[byte]
  $b.AddRange([byte[]](0x1B, 0x40))
  $b.AddRange([byte[]](0x1B, 0x61, 0x01))
  $b.AddRange([System.Text.Encoding]::ASCII.GetBytes("TEST PRINT`n`n"))
  $b.AddRange([byte[]](0x1B, 0x61, 0x00))
  $b.AddRange([System.Text.Encoding]::ASCII.GetBytes("RestroBill printer check`n"))
  $b.AddRange([System.Text.Encoding]::ASCII.GetBytes("Rupee as Rs.   : Rs.123.45`n"))
  $b.AddRange([System.Text.Encoding]::UTF8.GetBytes("Rupee as symbol: " + [char]0x20B9 + "123.45`n"))
  $b.AddRange([System.Text.Encoding]::ASCII.GetBytes("1234567890123456789012345678901234567890123456789`n"))
  $b.AddRange([System.Text.Encoding]::ASCII.GetBytes("Paper should be cut below this line`n`n`n`n"))
  $b.AddRange([byte[]](0x1D, 0x56, 0x42, 0x05))
  return ,$b.ToArray()
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class RawPrint {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool OpenPrinter(string name, out IntPtr h, IntPtr pd);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool StartDocPrinter(IntPtr h, int level, [In] DOCINFO di);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)]
  public static extern bool WritePrinter(IntPtr h, IntPtr bytes, int count, out int written);
  public static string Send(string printer, byte[] data, string docName) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) return "OPEN:" + Marshal.GetLastWin32Error();
    try {
      DOCINFO di = new DOCINFO(); di.pDocName = docName; di.pDataType = "RAW";
      if (!StartDocPrinter(h, 1, di)) return "STARTDOC:" + Marshal.GetLastWin32Error();
      try {
        if (!StartPagePrinter(h)) return "STARTPAGE:" + Marshal.GetLastWin32Error();
        IntPtr p = Marshal.AllocCoTaskMem(data.Length);
        try {
          Marshal.Copy(data, 0, p, data.Length);
          int written;
          if (!WritePrinter(h, p, data.Length, out written) || written != data.Length) return "WRITE:" + Marshal.GetLastWin32Error();
        } finally { Marshal.FreeCoTaskMem(p); EndPagePrinter(h); }
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
    return "OK";
  }
}
'@

function Report([string]$what, [string]$sent) {
  if ($sent -eq 'OK') {
    Say "  Sent OK to $what."
    $paper = Ask "  Did paper come out with 'TEST PRINT' and a cut?  (Y = yes, N = no)"
    if ($paper -match '^[Yy]') { Say "  RESULT for ${what}: PRINTED (paper came out)" } else { Say "  RESULT for ${what}: SENT BUT NO PAPER - check paper, power, cover and the printer model" }
  } else {
    Say "  RESULT for ${what}: NOT PRINTED, because $sent"
  }
}

# ---------- 3. Optional tests ----------
Say "STEP 3: Test print (press Enter to skip any question)"

if ($printers.Count -gt 0) {
  $n = Ask "  Type the NUMBER of the Windows printer to test (from STEP 1)"
  if ($n -match '^\d+$' -and [int]$n -ge 1 -and [int]$n -le $printers.Count) {
    $name = $printers[[int]$n - 1].Name
    try {
      $r = [RawPrint]::Send($name, (New-TestBytes), 'RestroBill printer check')
      if ($r -eq 'OK') { Report "Windows printer '$name'" 'OK' } else { Report "Windows printer '$name'" "Windows said $r (printer offline, not a receipt printer, or wrong name)" }
    } catch { Report "Windows printer '$name'" $_.Exception.Message }
  }
}

$com = Ask "  Type the COM port to test, for example COM3"
if ($com) {
  $baud = Ask "  Baud rate (press Enter for 9600)"
  if (-not $baud) { $baud = 9600 }
  try {
    $sp = New-Object System.IO.Ports.SerialPort $com, ([int]$baud), 'None', 8, 'One'
    $sp.WriteTimeout = 8000
    $sp.Open()
    $bytes = New-TestBytes
    $sp.Write($bytes, 0, $bytes.Length)
    Start-Sleep -Milliseconds 500
    $sp.Close()
    Report "COM port $com at $baud baud" 'OK'
  } catch { Report "COM port $com" ("the port could not be used (" + $_.Exception.Message + "). Is the printer on and paired? Is another program using it?") }
}

$ip = Ask "  Type the IP address of a network printer, for example 192.168.1.50"
if ($ip) {
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $iar = $client.BeginConnect($ip, 9100, $null, $null)
    if (-not $iar.AsyncWaitHandle.WaitOne(5000)) { throw "no answer from $ip on port 9100 within 5 seconds" }
    $client.EndConnect($iar)
    $stream = $client.GetStream()
    $bytes = New-TestBytes
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
    Start-Sleep -Milliseconds 500
    $client.Close()
    Report "network printer $ip" 'OK'
  } catch { Report "network printer $ip" $_.Exception.Message }
}

Say ""
Say "Done. This result was saved to: $resultFile"
$log | Set-Content -Path $resultFile -Encoding UTF8
Write-Host ""
Write-Host "Please send the file printer-check-result.txt (on your Desktop) to your RestroBill helper."
