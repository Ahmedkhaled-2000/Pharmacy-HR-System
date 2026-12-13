# Persistent Windows Raw Printer Spooler (winspool.Drv)
# Receives JSON lines on STDIN: {"printerName":"...","dataBase64":"...","docName":"..."}
# Emits JSON lines on STDOUT: {"ok":true} or {"ok":false,"error":"..."}

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public class PharmaRawPrinterHelper
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public class DOCINFOW
    {
        [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
    }

    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode, CallingConvention = CallingConvention.StdCall)]
    public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);

    [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOW di);

    [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);

    public static string SendBytes(string printerName, byte[] bytes, string docName)
    {
        IntPtr hPrinter = IntPtr.Zero;
        if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero))
        {
            return "OpenPrinter failed (Win32=" + Marshal.GetLastWin32Error() + ")";
        }
        try
        {
            DOCINFOW di = new DOCINFOW();
            di.pDocName = string.IsNullOrEmpty(docName) ? "PharmaReceipt" : docName;
            di.pDataType = "RAW";
            if (!StartDocPrinter(hPrinter, 1, di))
            {
                return "StartDocPrinter failed (Win32=" + Marshal.GetLastWin32Error() + ")";
            }
            try
            {
                if (!StartPagePrinter(hPrinter))
                {
                    return "StartPagePrinter failed (Win32=" + Marshal.GetLastWin32Error() + ")";
                }
                try
                {
                    IntPtr pUnmanagedBytes = Marshal.AllocCoTaskMem(bytes.Length);
                    try
                    {
                        Marshal.Copy(bytes, 0, pUnmanagedBytes, bytes.Length);
                        int written = 0;
                        if (!WritePrinter(hPrinter, pUnmanagedBytes, bytes.Length, out written))
                        {
                            return "WritePrinter failed (Win32=" + Marshal.GetLastWin32Error() + ")";
                        }
                    }
                    finally
                    {
                        Marshal.FreeCoTaskMem(pUnmanagedBytes);
                    }
                }
                finally
                {
                    EndPagePrinter(hPrinter);
                }
            }
            finally
            {
                EndDocPrinter(hPrinter);
            }
        }
        finally
        {
            ClosePrinter(hPrinter);
        }
        return "OK";
    }
}
"@

[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    try {
        $req = $line | ConvertFrom-Json
        $bytes = [Convert]::FromBase64String([string]$req.dataBase64)
        $res = [PharmaRawPrinterHelper]::SendBytes([string]$req.printerName, $bytes, [string]$req.docName)
        if ($res -eq "OK") {
            [Console]::Out.WriteLine('{"ok":true}')
        } else {
            $errObj = @{ ok = $false; error = $res } | ConvertTo-Json -Compress
            [Console]::Out.WriteLine($errObj)
        }
    } catch {
        $errObj = @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
        [Console]::Out.WriteLine($errObj)
    }
    [Console]::Out.Flush()
}
