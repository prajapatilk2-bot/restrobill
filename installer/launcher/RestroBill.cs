// RestroBill shortcut launcher. Opens the app in a clean window (Edge/Chrome "app" mode), or the default browser.
// Compiled in CI with the Windows C# compiler (C# 5 syntax only). No console window.
using System;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;

public static class Launcher
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int MessageBox(IntPtr hWnd, string text, string caption, uint type);

    public static string DataDir()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "RestroBill");
    }

    public static int ReadPort()
    {
        try
        {
            string json = File.ReadAllText(Path.Combine(DataDir(), "config.json"));
            Match m = Regex.Match(json, "\"port\"\\s*:\\s*(\\d+)");
            if (m.Success) return int.Parse(m.Groups[1].Value);
        }
        catch (Exception) { }
        return 3000;
    }

    public static bool PortOpen(int port)
    {
        try
        {
            using (TcpClient c = new TcpClient())
            {
                IAsyncResult r = c.BeginConnect("127.0.0.1", port, null, null);
                bool ok = r.AsyncWaitHandle.WaitOne(800);
                if (ok) c.EndConnect(r);
                return ok && c.Connected;
            }
        }
        catch (Exception) { return false; }
    }

    public static string FindBrowser()
    {
        string[] candidates = new string[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Google\Chrome\Application\chrome.exe")
        };
        foreach (string c in candidates) { if (File.Exists(c)) return c; }
        return null;
    }

    public static void OpenWindow(string url)
    {
        string browser = FindBrowser();
        if (browser != null)
        {
            ProcessStartInfo psi = new ProcessStartInfo(browser, "--app=" + url);
            psi.UseShellExecute = false;
            Process.Start(psi);
            return;
        }
        ProcessStartInfo d = new ProcessStartInfo(url);
        d.UseShellExecute = true;
        Process.Start(d);
    }

    public static int Main(string[] args)
    {
        string what = args.Length > 0 ? args[0].ToLowerInvariant() : "admin";
        string path = "/admin";
        if (what == "pos") path = "/pos";
        else if (what == "waiter") path = "/waiter";
        else if (what == "share") path = "/admin/share";
        else if (what == "welcome") path = "/admin/welcome";

        int port = ReadPort();
        // right after a reboot the service needs a few seconds
        for (int i = 0; i < 45 && !PortOpen(port); i++) Thread.Sleep(1000);
        if (!PortOpen(port))
        {
            MessageBox(IntPtr.Zero,
                "RestroBill is not answering yet.\n\nPlease wait a minute and try again. If it still does not open, double-click \"RestroBill Doctor\" on the desktop and press Auto-fix.",
                "RestroBill", 0x30);
            return 1;
        }
        OpenWindow("http://127.0.0.1:" + port + path);
        return 0;
    }
}
