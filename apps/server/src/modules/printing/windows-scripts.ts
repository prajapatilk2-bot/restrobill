/**
 * PowerShell used on Windows PCs. No printer sharing and no `copy /b` needed:
 *  - RAW printing goes straight to the Windows print spooler with the datatype "RAW" (winspool.drv).
 *  - Serial / Bluetooth printers are written through .NET SerialPort.
 * NOT TESTED ON A REAL WINDOWS PC from the Linux build machine – run scripts\printer-check.bat on the client's PC.
 * scripts/printer-tools.ps1 contains the same C# (a unit test keeps the two in step).
 */

export const RAWPRINT_CSHARP = `using System;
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
}`;

export const RAW_PRINT_PS1 = `param([string]$PrinterName, [string]$FilePath)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${RAWPRINT_CSHARP}
'@
$bytes = [System.IO.File]::ReadAllBytes($FilePath)
$r = [RawPrint]::Send($PrinterName, $bytes, 'RestroBill ticket')
if ($r -ne 'OK') { [Console]::Error.WriteLine($r); exit 2 }
`;

export const SERIAL_PRINT_PS1 = `param([string]$PortName, [int]$BaudRate, [string]$FilePath)
$ErrorActionPreference = 'Stop'
try {
  $p = New-Object System.IO.Ports.SerialPort $PortName, $BaudRate, 'None', 8, 'One'
  $p.WriteTimeout = 8000
  try { $p.Open() } catch { [Console]::Error.WriteLine('SERIALOPEN:' + $_.Exception.Message); exit 3 }
  $bytes = [System.IO.File]::ReadAllBytes($FilePath)
  $p.Write($bytes, 0, $bytes.Length)
  Start-Sleep -Milliseconds 400
  $p.Close()
} catch { [Console]::Error.WriteLine('SERIAL:' + $_.Exception.Message); exit 2 }
`;

export const LIST_PRINTERS_COMMAND =
  'Get-Printer | Select-Object Name,DriverName,PortName,PrinterStatus | ConvertTo-Json -Compress';

export const LIST_COM_COMMAND =
  "$names=@{}; Get-CimInstance Win32_PnPEntity -Filter \"Name like '%(COM%'\" | ForEach-Object { if ($_.Name -match '\\((COM\\d+)\\)') { $names[$Matches[1]]=$_.Name } }; " +
  "[System.IO.Ports.SerialPort]::GetPortNames() | ForEach-Object { [pscustomobject]@{port=$_; name=$(if($names[$_]){$names[$_]}else{$_})} } | ConvertTo-Json -Compress";
