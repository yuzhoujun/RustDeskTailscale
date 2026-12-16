using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using Microsoft.Win32;

namespace RustDeskTailscale
{
    public class Peer
    {
        public string Device;
        public string OS;
        public string Status;
        public string IP;
        public string DNS;
        public bool Online;
    }

    static class Paths
    {
        public static string Tailscale
        {
            get
            {
                string p = @"C:\Program Files\Tailscale\tailscale.exe";
                if (File.Exists(p)) return p;
                return "tailscale.exe";
            }
        }

        public static string RustDesk
        {
            get { return @"C:\Program Files\RustDesk\RustDesk.exe"; }
        }
    }

    static class TailscaleApi
    {
        public static string Run(string args)
        {
            var psi = new ProcessStartInfo(Paths.Tailscale, args)
            {
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true
            };
            using (var p = Process.Start(psi))
            {
                string output = p.StandardOutput.ReadToEnd();
                p.WaitForExit(15000);
                if (p.ExitCode != 0)
                    throw new Exception("tailscale " + args + " failed: " + p.StandardError.ReadToEnd());
                return output;
            }
        }

        public static string LocalIP()
        {
            try
            {
                string s = Run("ip -4").Trim();
                if (s.Length == 0) return "not connected";
                return s.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries)[0];
            }
            catch { return "not connected"; }
        }

        public static List<Peer> Peers()
        {
            string json = Run("status --json");
            var ser = new JavaScriptSerializer();
            var root = (Dictionary<string, object>)ser.DeserializeObject(json);
            var result = new List<Peer>();
            if (!root.ContainsKey("Peer")) return result;
            var peers = (Dictionary<string, object>)root["Peer"];
            foreach (KeyValuePair<string, object> kv in peers)
            {
                var d = (Dictionary<string, object>)kv.Value;
                string host = d.ContainsKey("HostName") ? Convert.ToString(d["HostName"]) : "";
                string os = d.ContainsKey("OS") ? Convert.ToString(d["OS"]) : "";
                string dns = d.ContainsKey("DNSName") ? Convert.ToString(d["DNSName"]) : "";
                bool online = d.ContainsKey("Online") && Convert.ToBoolean(d["Online"]);
                string ip = null;
                if (d.ContainsKey("TailscaleIPs"))
                {
                    var arr = (object[])d["TailscaleIPs"];
                    foreach (var item in arr)
                    {
                        string s = Convert.ToString(item);
                        if (Regex.IsMatch(s, @"^\d+\.\d+\.\d+\.\d+$")) { ip = s; break; }
                    }
                }
                if (ip == null) continue;
                result.Add(new Peer
                {
                    Device = host,
                    OS = os,
                    Status = online ? "Online" : "Offline",
                    IP = ip,
                    DNS = dns,
                    Online = online
                });
            }
            result.Sort(delegate(Peer a, Peer b)
            {
                int byStatus = b.Online.CompareTo(a.Online);
                if (byStatus != 0) return byStatus;
                return string.Compare(a.Device, b.Device, StringComparison.OrdinalIgnoreCase);
            });
            return result;
        }

        public static void Connect(string ip)
        {
            Process.Start(new ProcessStartInfo(Paths.RustDesk, "--connect " + ip + ":21118")
            {
                UseShellExecute = true
            });
        }
    }

    static class Autostart
    {
        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        const string ValueName = "RustDeskTailscale";

        public static bool Enabled
        {
            get
            {
                using (var k = Registry.CurrentUser.OpenSubKey(RunKey))
                    return k != null && k.GetValue(ValueName) != null;
            }
        }

        public static void Set(bool enabled)
        {
            using (var k = Registry.CurrentUser.CreateSubKey(RunKey))
            {
                if (enabled)
                    k.SetValue(ValueName, "\"" + Application.ExecutablePath + "\" --tray");
                else
                    k.DeleteValue(ValueName, false);
            }
        }
    }

    public class MainForm : Form
    {
        ListView list;
        Label localIp;
        Label status;
        Button refreshBtn;
        Button connectBtn;
        Button copyBtn;
        CheckBox autoStart;

        public MainForm()
        {
            Text = "RustDesk over Tailscale";
            Width = 900;
            Height = 560;
            StartPosition = FormStartPosition.CenterScreen;
            try { Icon = Icon.ExtractAssociatedIcon(Paths.RustDesk); } catch { }

            var table = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 3 };
            table.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            table.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            table.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            Controls.Add(table);

            var top = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, Padding = new Padding(8, 8, 8, 4) };
            top.Controls.Add(new Label { Text = "Local Tailscale IP:", AutoSize = true, Padding = new Padding(0, 8, 0, 0) });
            localIp = new Label { Text = "-", AutoSize = true, Padding = new Padding(0, 8, 16, 0) };
            top.Controls.Add(localIp);
            refreshBtn = new Button { Text = "Refresh", Width = 80 };
            connectBtn = new Button { Text = "Connect", Width = 80 };
            copyBtn = new Button { Text = "Copy IP", Width = 80 };
            autoStart = new CheckBox { Text = "Start with Windows", AutoSize = true, Padding = new Padding(16, 8, 0, 0), Checked = Autostart.Enabled };
            top.Controls.Add(refreshBtn);
            top.Controls.Add(connectBtn);
            top.Controls.Add(copyBtn);
            top.Controls.Add(autoStart);
            table.Controls.Add(top, 0, 0);

            list = new ListView { Dock = DockStyle.Fill, View = View.Details, FullRowSelect = true, GridLines = true };
            list.Columns.Add("Device", 300);
            list.Columns.Add("OS", 100);
            list.Columns.Add("Status", 80);
            list.Columns.Add("Tailscale IP", 140);
            list.Columns.Add("MagicDNS", 220);
            table.Controls.Add(list, 0, 1);

            status = new Label { Text = "Ready", Dock = DockStyle.Fill, Padding = new Padding(8, 4, 0, 4), AutoSize = true };
            table.Controls.Add(status, 0, 2);

            refreshBtn.Click += delegate { Reload(); };
            connectBtn.Click += delegate { ConnectSelected(); };
            copyBtn.Click += delegate
            {
                if (list.SelectedItems.Count > 0)
                {
                    Peer p = (Peer)list.SelectedItems[0].Tag;
                    Clipboard.SetText(p.IP);
                    status.Text = "Copied " + p.IP;
                }
            };
            list.DoubleClick += delegate { ConnectSelected(); };
            autoStart.CheckedChanged += delegate { Autostart.Set(autoStart.Checked); };
            Load += delegate { Reload(); };
            FormClosing += delegate(object sender, FormClosingEventArgs e)
            {
                if (!TrayContext.Exiting)
                {
                    e.Cancel = true;
                    Hide();
                }
            };
        }

        public void Reload()
        {
            try
            {
                List<Peer> peers = TailscaleApi.Peers();
                list.BeginUpdate();
                list.Items.Clear();
                foreach (Peer p in peers)
                {
                    var item = new ListViewItem(new[] { p.Device, p.OS, p.Status, p.IP, p.DNS });
                    item.Tag = p;
                    list.Items.Add(item);
                }
                list.EndUpdate();
                localIp.Text = TailscaleApi.LocalIP();
                status.Text = "Peers: " + peers.Count + ". Double-click a device or select it and click Connect.";
            }
            catch (Exception ex)
            {
                status.Text = "Tailscale error: " + ex.Message;
            }
        }

        void ConnectSelected()
        {
            if (list.SelectedItems.Count == 0) { status.Text = "Select a device first."; return; }
            Peer p = (Peer)list.SelectedItems[0].Tag;
            if (!p.Online) { status.Text = p.Device + " is offline."; return; }
            TailscaleApi.Connect(p.IP);
            status.Text = "Connecting to " + p.Device + " via " + p.IP + ":21118";
        }
    }

    public class TrayContext : ApplicationContext
    {
        public static bool Exiting;
        NotifyIcon tray;
        ContextMenuStrip menu;
        MainForm form;

        public TrayContext(string[] args)
        {
            Exiting = false;
            form = new MainForm();
            IntPtr unused = form.Handle; // create handle for cross-thread show
            tray = new NotifyIcon();
            try { tray.Icon = Icon.ExtractAssociatedIcon(Paths.RustDesk); }
            catch { tray.Icon = SystemIcons.Application; }
            tray.Text = "RustDesk over Tailscale";
            tray.Visible = true;
            menu = new ContextMenuStrip();
            menu.Opening += delegate { RebuildMenu(); };
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += delegate { ShowForm(); };

            if (Array.IndexOf(args, "--show") >= 0)
                ShowForm();
        }

        public void ShowMainForm()
        {
            if (form == null || form.IsDisposed) form = new MainForm();
            if (form.InvokeRequired) form.BeginInvoke(new Action(ShowForm));
            else ShowForm();
        }

        void ShowForm()
        {
            if (form == null || form.IsDisposed) form = new MainForm();
            form.Show();
            if (form.WindowState == FormWindowState.Minimized) form.WindowState = FormWindowState.Normal;
            form.Activate();
            form.BringToFront();
        }

        void RebuildMenu()
        {
            menu.Items.Clear();
            menu.Items.Add(new ToolStripMenuItem("Open RustDesk Tailscale", null, delegate { ShowForm(); }));
            menu.Items.Add(new ToolStripSeparator());

            try
            {
                List<Peer> peers = TailscaleApi.Peers();
                int n = 0;
                foreach (Peer p in peers)
                {
                    if (!p.Online) continue;
                    n++;
                    string ip = p.IP;
                    string device = p.Device;
                    var item = new ToolStripMenuItem(device + "   (" + ip + ")");
                    item.Click += delegate
                    {
                        TailscaleApi.Connect(ip);
                        if (form != null && !form.IsDisposed) form.Reload();
                    };
                    menu.Items.Add(item);
                }
                if (n == 0) menu.Items.Add(new ToolStripMenuItem("No online devices") { Enabled = false });
            }
            catch (Exception ex)
            {
                menu.Items.Add(new ToolStripMenuItem("Tailscale error: " + ex.Message) { Enabled = false });
            }

            menu.Items.Add(new ToolStripSeparator());
            var auto = new ToolStripMenuItem("Start with Windows");
            auto.CheckOnClick = true;
            auto.Checked = Autostart.Enabled;
            auto.Click += delegate { Autostart.Set(auto.Checked); };
            menu.Items.Add(auto);
            menu.Items.Add(new ToolStripMenuItem("Exit", null, delegate { ExitApp(); }));
        }

        void ExitApp()
        {
            Exiting = true;
            if (tray != null) tray.Visible = false;
            if (form != null) form.Dispose();
            ExitThread();
        }
    }

    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            bool created;
            using (var mutex = new Mutex(true, "RustDeskTailscaleGui", out created))
            {
                if (!created)
                {
                    try
                    {
                        using (var ev = EventWaitHandle.OpenExisting("RustDeskTailscaleShow"))
                            ev.Set();
                    }
                    catch { }
                    return;
                }

                EventWaitHandle showEvent = null;
                try { showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, "RustDeskTailscaleShow"); }
                catch { }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                var context = new TrayContext(args);
                if (showEvent != null)
                {
                    var waiter = new Thread(delegate()
                    {
                        while (true)
                        {
                            showEvent.WaitOne();
                            try { context.ShowMainForm(); } catch { }
                        }
                    });
                    waiter.IsBackground = true;
                    waiter.Start();
                }
                Application.Run(context);
                if (showEvent != null) showEvent.Close();
            }
        }
    }
}
