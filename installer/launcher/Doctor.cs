// RestroBill Doctor launcher. Starts the Doctor page server with the bundled Node and opens it in a clean window.
// Runs as administrator (see doctor.manifest) because "Auto-fix" restarts the service and changes the firewall rule.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;

public static class DoctorLauncher
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int MessageBox(IntPtr hWnd, string text, string caption, uint type);

    public static int Main(string[] args)
    {
        string root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        string node = Path.Combine(root, @"node\node.exe");
        string cli = Path.Combine(root, @"app\apps\server\dist\installer\cli.js");
        string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "RestroBill");
        if (!File.Exists(node) || !File.Exists(cli))
        {
            MessageBox(IntPtr.Zero, "RestroBill Doctor cannot find its files. Please run the RestroBill installer again (your data is kept).", "RestroBill Doctor", 0x10);
            return 1;
        }
        ProcessStartInfo psi = new ProcessStartInfo(node, "\"" + cli + "\" doctor-ui --app \"" + root + "\" --data \"" + data + "\"");
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardOutput = true;
        Process p = Process.Start(psi);
        string line = p.StandardOutput.ReadLine();
        Match m = line == null ? null : Regex.Match(line, "\"url\"\\s*:\\s*\"([^\"]+)\"");
        if (m == null || !m.Success)
        {
            MessageBox(IntPtr.Zero, "RestroBill Doctor could not start.", "RestroBill Doctor", 0x10);
            return 1;
        }
        Launcher.OpenWindow(m.Groups[1].Value);
        p.WaitForExit();     // the page tells the server to quit when its window is closed
        return 0;
    }
}
