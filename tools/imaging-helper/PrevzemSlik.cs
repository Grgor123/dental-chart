// "Prevzem slik" — the Windows helper that brings X-rays from the practice's
// imaging software (CLINIVIEW or any program that can export to a folder)
// into the dental app (migration 077, imaging-device Edge Function).
//
// It sits in the system tray, watches one folder, and sends every new file
// there to the app with this PC's device key (Nastavitve → Slikovne naprave).
// The app decides which patient it belongs to. Sent files are moved to the
// "Poslano\<date>" subfolder, so nothing is sent twice and nothing is lost.
//
// Written for the C# 5 compiler and .NET Framework 4.8 that ship with every
// Windows 10/11 — nothing to install. Build: build.ps1 (next to this file).

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Prevzem slik")]
[assembly: AssemblyProduct("Prevzem slik")]
[assembly: AssemblyDescription("Prenos rentgenskih posnetkov v kartoteko")]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyFileVersion("1.1.0.0")]

namespace PrevzemSlik
{
    static class Program
    {
        public const string Version = "1.1";

        [STAThread]
        static void Main()
        {
            bool created;
            using (var mutex = new Mutex(true, "Local\\PrevzemSlik-single-instance", out created))
            {
                if (!created)
                {
                    MessageBox.Show("Program Prevzem slik že teče — poiščite ikono ob uri (spodaj desno).", "Prevzem slik",
                        MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return;
                }
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new TrayApp());
                GC.KeepAlive(mutex);
            }
        }
    }

    // ------------------------------------------------------------------ Settings
    class Config
    {
        public string Key = "";
        public string Folder = "";
        public bool Autostart = true;

        static string Dir { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "PrevzemSlik"); } }
        static string FilePath { get { return Path.Combine(Dir, "config.json"); } }
        public static string LogPath { get { return Path.Combine(Dir, "log.txt"); } }

        public bool Complete { get { return Key.Length > 0 && Folder.Length > 0; } }

        public static Config Load()
        {
            var c = new Config();
            try
            {
                if (!File.Exists(FilePath)) return c;
                var d = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(FilePath, Encoding.UTF8));
                object v;
                if (d.TryGetValue("key", out v) && v != null)
                {
                    // The key is stored encrypted for this Windows user (DPAPI).
                    var bytes = ProtectedData.Unprotect(Convert.FromBase64String((string)v), null, DataProtectionScope.CurrentUser);
                    c.Key = Encoding.UTF8.GetString(bytes);
                }
                if (d.TryGetValue("folder", out v) && v != null) c.Folder = (string)v;
                if (d.TryGetValue("autostart", out v) && v is bool) c.Autostart = (bool)v;
            }
            catch (Exception e)
            {
                Log.Write("Nastavitev ni bilo mogoče prebrati: " + e.Message);
            }
            return c;
        }

        public void Save()
        {
            Directory.CreateDirectory(Dir);
            var protectedKey = Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(Key), null, DataProtectionScope.CurrentUser));
            var d = new Dictionary<string, object>();
            d["key"] = protectedKey;
            d["folder"] = Folder;
            d["autostart"] = Autostart;
            File.WriteAllText(FilePath, new JavaScriptSerializer().Serialize(d), Encoding.UTF8);
            ApplyAutostart();
        }

        void ApplyAutostart()
        {
            try
            {
                using (var run = Registry.CurrentUser.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Run", true))
                {
                    if (run == null) return;
                    if (Autostart) run.SetValue("PrevzemSlik", "\"" + Application.ExecutablePath + "\"");
                    else if (run.GetValue("PrevzemSlik") != null) run.DeleteValue("PrevzemSlik");
                }
            }
            catch (Exception e)
            {
                Log.Write("Samodejnega zagona ni bilo mogoče nastaviti: " + e.Message);
            }
        }
    }

    static class Log
    {
        static readonly object Gate = new object();

        public static void Write(string line)
        {
            lock (Gate)
            {
                try
                {
                    var path = Config.LogPath;
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    var info = new FileInfo(path);
                    if (info.Exists && info.Length > 1024 * 1024)
                    {
                        var old = Path.Combine(info.DirectoryName, "log.old.txt");
                        if (File.Exists(old)) File.Delete(old);
                        File.Move(path, old);
                    }
                    File.AppendAllText(path, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + line + Environment.NewLine, Encoding.UTF8);
                }
                catch
                {
                    // Logging must never stop the program.
                }
            }
        }
    }

    // ------------------------------------------------------------------ The app's API
    class ApiException : Exception
    {
        public readonly string Code;
        public readonly int Status;

        public ApiException(string code, int status, string message) : base(message)
        {
            Code = code;
            Status = status;
        }
    }

    class Api
    {
        static readonly Regex KeyFormat = new Regex("^img_([a-z0-9]{1,40})_[A-Za-z0-9]{40}$");
        readonly string key;
        readonly string endpoint;
        readonly HttpClient http;
        readonly HttpClient uploadHttp;

        public static bool ValidKey(string key)
        {
            return KeyFormat.IsMatch(key ?? "");
        }

        public Api(string key)
        {
            var m = KeyFormat.Match(key);
            if (!m.Success) throw new ApiException("invalid_key", 0, "Ključ naprave ni pravilen.");
            this.key = key;
            endpoint = "https://" + m.Groups[1].Value + ".supabase.co/functions/v1/imaging-device";
            http = new HttpClient();
            http.Timeout = TimeSpan.FromSeconds(60);
            uploadHttp = new HttpClient();
            uploadHttp.Timeout = TimeSpan.FromMinutes(10);
        }

        public Dictionary<string, object> Call(Dictionary<string, object> body)
        {
            var request = new HttpRequestMessage(HttpMethod.Post, endpoint);
            request.Headers.Add("X-Device-Key", key);
            request.Content = new StringContent(new JavaScriptSerializer().Serialize(body), Encoding.UTF8, "application/json");
            HttpResponseMessage response;
            try
            {
                response = http.SendAsync(request).Result;
            }
            catch (AggregateException e)
            {
                throw new ApiException("network", 0, "Ni povezave s strežnikom (" + e.GetBaseException().Message + ").");
            }
            var text = response.Content.ReadAsStringAsync().Result;
            Dictionary<string, object> result = null;
            try
            {
                result = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(text);
            }
            catch
            {
                // Not JSON (e.g. a gateway error page).
            }
            if (result == null) result = new Dictionary<string, object>();
            object error;
            if (!response.IsSuccessStatusCode || result.TryGetValue("error", out error))
            {
                string code = result.TryGetValue("error", out error) && error != null ? error.ToString() : "http_" + (int)response.StatusCode;
                throw new ApiException(code, (int)response.StatusCode, Describe(code));
            }
            return result;
        }

        public void Upload(string url, byte[] bytes, string contentType)
        {
            var content = new ByteArrayContent(bytes);
            content.Headers.ContentType = new MediaTypeHeaderValue(contentType);
            HttpResponseMessage response;
            try
            {
                response = uploadHttp.PutAsync(url, content).Result;
            }
            catch (AggregateException e)
            {
                throw new ApiException("network", 0, "Nalaganje ni uspelo (" + e.GetBaseException().Message + ").");
            }
            if (!response.IsSuccessStatusCode)
                throw new ApiException("upload", (int)response.StatusCode, "Nalaganje ni uspelo (HTTP " + (int)response.StatusCode + ").");
        }

        public static string Describe(string code)
        {
            switch (code)
            {
                case "invalid_key": return "Ključ naprave ni veljaven.";
                case "revoked": return "Ključ naprave je preklican — v aplikaciji dodajte napravo znova.";
                case "unsupported_type": return "Te vrste datoteke ni mogoče prenesti.";
                case "too_large": return "Datoteka je prevelika (največ 50 MB).";
                case "not_uploaded": return "Datoteka ni prispela na strežnik.";
                case "network": return "Ni povezave s strežnikom.";
                default: return "Napaka strežnika (" + code + ").";
            }
        }
    }

    // ------------------------------------------------------------------ Watching the folder
    class FileState
    {
        public long Length;
        public DateTime LastWrite;
        public int StableScans;
        public DateTime NextTry = DateTime.MinValue;
        public int Failures;
        public bool GaveUp;
    }

    class UploadResult
    {
        public string FileName;
        public string Target; // patient | inbox | duplicate
        public string PatientName;
    }

    class Watcher
    {
        public const long MaxSize = 50L * 1024 * 1024;
        static readonly string[] Allowed = { ".dcm", ".dicom", ".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff", ".zip", ".pdf" };
        static readonly Dictionary<string, string> Mime = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            { ".dcm", "application/dicom" }, { ".dicom", "application/dicom" }, { ".jpg", "image/jpeg" }, { ".jpeg", "image/jpeg" },
            { ".png", "image/png" }, { ".bmp", "image/bmp" }, { ".tif", "image/tiff" }, { ".tiff", "image/tiff" },
            { ".zip", "application/zip" }, { ".pdf", "application/pdf" },
        };

        readonly Dictionary<string, FileState> seen = new Dictionary<string, FileState>(StringComparer.OrdinalIgnoreCase);

        static bool IsDicom(byte[] head)
        {
            return head.Length > 132 && head[128] == 0x44 && head[129] == 0x49 && head[130] == 0x43 && head[131] == 0x4D;
        }

        static byte[] ReadHead(string path)
        {
            using (var s = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                var buf = new byte[132];
                int read = 0, n;
                while (read < 132 && (n = s.Read(buf, read, 132 - read)) > 0) read += n;
                if (read < 132) Array.Resize(ref buf, read);
                return buf;
            }
        }

        /// A file another program is still writing can't be opened exclusively.
        static bool Writable(string path)
        {
            try
            {
                using (new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.None)) { }
                return true;
            }
            catch (IOException)
            {
                return false;
            }
        }

        /// Files in the folder (not subfolders) that have stayed the same for two scans.
        public List<string> Ready(string folder, Action<string> note)
        {
            var ready = new List<string>();
            string[] files;
            try
            {
                files = Directory.GetFiles(folder);
            }
            catch (Exception e)
            {
                note("Mape ni mogoče brati: " + e.Message);
                return ready;
            }
            var present = new HashSet<string>(files, StringComparer.OrdinalIgnoreCase);
            foreach (var old in new List<string>(seen.Keys)) if (!present.Contains(old)) seen.Remove(old);

            foreach (var path in files)
            {
                var name = Path.GetFileName(path);
                if (name.StartsWith("~") || name.StartsWith(".") || name.Equals("Thumbs.db", StringComparison.OrdinalIgnoreCase)
                    || name.Equals("desktop.ini", StringComparison.OrdinalIgnoreCase)) continue;
                var ext = Path.GetExtension(path).ToLowerInvariant();
                if (ext == ".tmp" || ext == ".part" || ext == ".crdownload") continue;
                FileInfo info;
                try
                {
                    info = new FileInfo(path);
                    if ((info.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0) continue;
                }
                catch
                {
                    continue;
                }
                FileState st;
                if (!seen.TryGetValue(path, out st))
                {
                    st = new FileState { Length = info.Length, LastWrite = info.LastWriteTimeUtc };
                    seen[path] = st;
                    continue; // first sighting — wait for the next scan
                }
                if (st.GaveUp) continue;
                if (st.Length != info.Length || st.LastWrite != info.LastWriteTimeUtc)
                {
                    st.Length = info.Length;
                    st.LastWrite = info.LastWriteTimeUtc;
                    st.StableScans = 0;
                    continue;
                }
                st.StableScans++;
                if (DateTime.UtcNow < st.NextTry || info.Length == 0 || !Writable(path)) continue;
                ready.Add(path);
            }
            return ready;
        }

        public void Failed(string path, bool permanent)
        {
            FileState st;
            if (!seen.TryGetValue(path, out st)) return;
            st.Failures++;
            if (permanent) st.GaveUp = true;
            else st.NextTry = DateTime.UtcNow.AddMinutes(st.Failures < 3 ? 1 : 5);
        }

        public UploadResult Send(Api api, string path)
        {
            var name = Path.GetFileName(path);
            var ext = Path.GetExtension(path);
            var length = new FileInfo(path).Length;
            if (length > MaxSize) throw new ApiException("too_large", 0, Api.Describe("too_large"));
            var dicom = IsDicom(ReadHead(path));
            if (!dicom && Array.IndexOf(Allowed, ext.ToLowerInvariant()) < 0)
                throw new ApiException("unsupported_type", 0, Api.Describe("unsupported_type"));
            var bytes = File.ReadAllBytes(path);

            var start = new Dictionary<string, object>();
            start["action"] = "start";
            start["fileName"] = name;
            start["size"] = bytes.LongLength;
            start["isDicom"] = dicom;
            // The file's fingerprint: the server gives the same file the same
            // id, so a re-send after a lost answer isn't stored twice (1.1).
            start["fileKey"] = Sha256Hex(bytes);
            var started = api.Call(start);
            var imageId = (string)started["imageId"];
            object dup;
            if (started.TryGetValue("duplicate", out dup) && dup is bool && (bool)dup)
            {
                object t, n;
                return new UploadResult
                {
                    FileName = name,
                    Target = started.TryGetValue("target", out t) && t != null ? t.ToString() : "duplicate",
                    PatientName = started.TryGetValue("patientName", out n) && n != null ? n.ToString() : ""
                };
            }
            string mime;
            if (dicom) mime = "application/dicom";
            else if (!Mime.TryGetValue(ext, out mime)) mime = "application/octet-stream";
            api.Upload((string)started["uploadUrl"], bytes, mime);

            var finish = new Dictionary<string, object>();
            finish["action"] = "finish";
            finish["imageId"] = imageId;
            finish["fileName"] = name;
            finish["isDicom"] = dicom;
            var done = api.Call(finish);
            var result = new UploadResult { FileName = name };
            object v;
            result.Target = done.TryGetValue("target", out v) && v != null ? v.ToString() : "";
            result.PatientName = done.TryGetValue("patientName", out v) && v != null ? v.ToString() : "";
            return result;
        }

        static string Sha256Hex(byte[] bytes)
        {
            using (var sha = SHA256.Create())
            {
                var hash = sha.ComputeHash(bytes);
                var sb = new StringBuilder(hash.Length * 2);
                foreach (var b in hash) sb.Append(b.ToString("x2"));
                return sb.ToString();
            }
        }

        /// Moves a sent file to <folder>\Poslano\<date>\, keeping its name.
        public static void Archive(string folder, string path)
        {
            var dir = Path.Combine(Path.Combine(folder, "Poslano"), DateTime.Now.ToString("yyyy-MM-dd"));
            Directory.CreateDirectory(dir);
            var name = Path.GetFileNameWithoutExtension(path);
            var ext = Path.GetExtension(path);
            var target = Path.Combine(dir, name + ext);
            for (int i = 2; File.Exists(target); i++) target = Path.Combine(dir, name + " (" + i + ")" + ext);
            File.Move(path, target);
        }
    }

    // ------------------------------------------------------------------ Tray
    class TrayApp : ApplicationContext
    {
        readonly NotifyIcon tray = new NotifyIcon();
        readonly Control ui = new Control();
        readonly ToolStripMenuItem statusItem = new ToolStripMenuItem("Zaganjam …");
        readonly ToolStripMenuItem lastItem = new ToolStripMenuItem("Zadnji posnetek: —");
        readonly Watcher watcher = new Watcher();
        readonly System.Threading.Timer scanTimer;
        readonly System.Threading.Timer helloTimer;
        FileSystemWatcher fsw;
        Config config;
        Api api;
        int busy;
        string connection = "";
        string waiting = "";
        string problem = "";
        SettingsForm settingsOpen;

        public TrayApp()
        {
            ui.CreateControl();
            config = Config.Load();

            var menu = new ContextMenuStrip();
            var title = new ToolStripMenuItem("Prevzem slik " + Program.Version) { Enabled = false };
            title.Font = new Font(title.Font, FontStyle.Bold);
            statusItem.Enabled = false;
            lastItem.Enabled = false;
            menu.Items.Add(title);
            menu.Items.Add(statusItem);
            menu.Items.Add(lastItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Pošlji zdaj", null, delegate { ScanSoon(); });
            menu.Items.Add("Odpri mapo za izvoz", null, delegate { OpenFolder(); });
            menu.Items.Add("Nastavitve …", null, delegate { ShowSettings(); });
            menu.Items.Add("Dnevnik", null, delegate { OpenLog(); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Izhod", null, delegate { Quit(); });
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += delegate { ShowSettings(); };
            tray.Visible = true;

            scanTimer = new System.Threading.Timer(delegate { Scan(); }, null, Timeout.Infinite, Timeout.Infinite);
            helloTimer = new System.Threading.Timer(delegate { Hello(); }, null, Timeout.Infinite, Timeout.Infinite);
            Apply();
            if (!config.Complete) ShowSettings();
        }

        void Apply()
        {
            api = null;
            problem = "";
            if (fsw != null)
            {
                fsw.EnableRaisingEvents = false;
                fsw.Dispose();
                fsw = null;
            }
            if (!config.Complete)
            {
                connection = "Program še ni nastavljen";
                Refresh();
                return;
            }
            try
            {
                api = new Api(config.Key);
                Directory.CreateDirectory(config.Folder);
                fsw = new FileSystemWatcher(config.Folder);
                fsw.IncludeSubdirectories = false;
                fsw.Created += delegate { ScanSoon(); };
                fsw.Renamed += delegate { ScanSoon(); };
                fsw.EnableRaisingEvents = true;
            }
            catch (Exception e)
            {
                problem = e.Message;
            }
            connection = "Povezujem …";
            Refresh();
            helloTimer.Change(0, 20000);
            scanTimer.Change(2000, 5000);
        }

        void ScanSoon()
        {
            scanTimer.Change(1500, 5000);
        }

        void Hello()
        {
            var a = api;
            if (a == null) return;
            try
            {
                var body = new Dictionary<string, object>();
                body["action"] = "hello";
                body["version"] = Program.Version;
                body["folder"] = config.Folder;
                var r = a.Call(body);
                object v;
                var practice = r.TryGetValue("practiceName", out v) && v != null ? v.ToString() : "";
                var w = "";
                if (r.TryGetValue("waiting", out v) && v is Dictionary<string, object>)
                {
                    object n;
                    if (((Dictionary<string, object>)v).TryGetValue("patientName", out n) && n != null) w = n.ToString();
                }
                UI(delegate
                {
                    connection = "Povezano: " + practice;
                    if (problem.StartsWith("Ni povezave") || problem.StartsWith("Ključ")) problem = "";
                    if (w != waiting && w.Length > 0) Balloon("Čaka na posnetke", w, ToolTipIcon.Info);
                    waiting = w;
                    Refresh();
                });
            }
            catch (ApiException e)
            {
                UI(delegate
                {
                    connection = e.Code == "network" ? "Ni povezave" : "Napaka povezave";
                    problem = e.Message;
                    Refresh();
                });
            }
            catch (Exception e)
            {
                Log.Write("hello: " + e.Message);
            }
        }

        void Scan()
        {
            if (Interlocked.Exchange(ref busy, 1) == 1) return;
            try
            {
                var a = api;
                var folder = config.Folder;
                if (a == null || folder.Length == 0 || !Directory.Exists(folder)) return;
                var ready = watcher.Ready(folder, delegate (string msg) { UI(delegate { problem = msg; Refresh(); }); });
                int toPatient = 0, toInbox = 0;
                var names = new List<string>();
                foreach (var path in ready)
                {
                    try
                    {
                        var result = watcher.Send(a, path);
                        Watcher.Archive(folder, path);
                        Log.Write(result.Target == "duplicate"
                            ? "Že poslano prej (ni shranjeno znova): " + result.FileName + (result.PatientName.Length > 0 ? " → " + result.PatientName : "")
                            : "Poslano: " + result.FileName + " → " + (result.Target == "patient" ? result.PatientName : "nerazvrščeno"));
                        if (result.Target == "patient" || result.Target == "duplicate")
                        {
                            toPatient++;
                            if (result.PatientName.Length > 0 && !names.Contains(result.PatientName)) names.Add(result.PatientName);
                        }
                        else toInbox++;
                        var label = DateTime.Now.ToString("HH:mm") + " " + result.FileName + " → " +
                                    (result.Target == "inbox" ? "nerazvrščeno" : (result.PatientName.Length > 0 ? result.PatientName : "shranjeno"));
                        UI(delegate { lastItem.Text = Short("Zadnji: " + label, 120); problem = ""; Refresh(); });
                    }
                    catch (ApiException e)
                    {
                        var permanent = e.Code == "unsupported_type" || e.Code == "too_large";
                        watcher.Failed(path, permanent);
                        Log.Write("Ni poslano: " + Path.GetFileName(path) + " — " + e.Message);
                        UI(delegate { problem = Path.GetFileName(path) + ": " + e.Message; Refresh(); });
                        if (e.Code == "invalid_key" || e.Code == "revoked" || e.Code == "network") break;
                    }
                    catch (Exception e)
                    {
                        watcher.Failed(path, false);
                        Log.Write("Ni poslano: " + Path.GetFileName(path) + " — " + e.Message);
                        UI(delegate { problem = Path.GetFileName(path) + ": " + e.Message; Refresh(); });
                    }
                }
                if (toPatient + toInbox > 0)
                {
                    var text = toPatient > 0
                        ? Count(toPatient) + " shranjeno" + (names.Count > 0 ? ": " + string.Join(", ", names.ToArray()) : "")
                        : "";
                    if (toInbox > 0)
                        text += (text.Length > 0 ? "\n" : "") + Count(toInbox) + " ni dodeljeno pacientu — v aplikaciji: Nerazvrščeni posnetki.";
                    UI(delegate { Balloon("Posnetki poslani", text, toInbox > 0 ? ToolTipIcon.Warning : ToolTipIcon.Info); });
                }
            }
            finally
            {
                Interlocked.Exchange(ref busy, 0);
            }
        }

        static string Count(int n)
        {
            return n == 1 ? "1 posnetek" : n + " posnetkov";
        }

        static string Short(string s, int max)
        {
            return s.Length <= max ? s : s.Substring(0, max - 1) + "…";
        }

        void Refresh()
        {
            var state = problem.Length > 0 ? 2 : (connection.StartsWith("Povezano") ? 0 : 1);
            var status = connection + (waiting.Length > 0 ? " — čaka: " + waiting : "");
            statusItem.Text = Short(problem.Length > 0 ? status + " · " + problem : status, 140);
            // NotifyIcon.Text is limited to 63 characters.
            tray.Text = Short("Prevzem slik — " + (problem.Length > 0 ? problem : status), 63);
            var old = tray.Icon;
            tray.Icon = MakeIcon(state);
            if (old != null) old.Dispose();
        }

        void Balloon(string title, string text, ToolTipIcon icon)
        {
            if (text.Length == 0) return;
            tray.ShowBalloonTip(5000, title, text, icon);
        }

        void UI(MethodInvoker action)
        {
            try
            {
                ui.BeginInvoke(action);
            }
            catch (InvalidOperationException)
            {
                // Closing.
            }
        }

        void OpenFolder()
        {
            if (config.Folder.Length > 0 && Directory.Exists(config.Folder))
                System.Diagnostics.Process.Start("explorer.exe", "\"" + config.Folder + "\"");
        }

        void OpenLog()
        {
            if (File.Exists(Config.LogPath)) System.Diagnostics.Process.Start("notepad.exe", "\"" + Config.LogPath + "\"");
        }

        void ShowSettings()
        {
            if (settingsOpen != null)
            {
                settingsOpen.Activate();
                return;
            }
            settingsOpen = new SettingsForm(config);
            if (settingsOpen.ShowDialog() == DialogResult.OK)
            {
                config = settingsOpen.Result;
                Apply();
            }
            settingsOpen.Dispose();
            settingsOpen = null;
        }

        void Quit()
        {
            if (MessageBox.Show("Ko je program zaprt, se posnetki ne prenašajo v kartoteko. Res zapreš?", "Prevzem slik",
                    MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
            scanTimer.Dispose();
            helloTimer.Dispose();
            if (fsw != null) fsw.Dispose();
            tray.Visible = false;
            tray.Dispose();
            ExitThread();
        }

        /// A small rounded square with an "R": teal = connected, grey = not yet, red = a problem.
        static Icon MakeIcon(int state)
        {
            var color = state == 0 ? Color.FromArgb(46, 110, 98) : state == 1 ? Color.FromArgb(128, 136, 134) : Color.FromArgb(179, 38, 30);
            using (var bmp = new Bitmap(32, 32))
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                using (var path = new GraphicsPath())
                {
                    const int r = 8;
                    path.AddArc(1, 1, r * 2, r * 2, 180, 90);
                    path.AddArc(30 - r * 2, 1, r * 2, r * 2, 270, 90);
                    path.AddArc(30 - r * 2, 30 - r * 2, r * 2, r * 2, 0, 90);
                    path.AddArc(1, 30 - r * 2, r * 2, r * 2, 90, 90);
                    path.CloseFigure();
                    using (var brush = new SolidBrush(color)) g.FillPath(brush, path);
                }
                using (var font = new Font("Segoe UI", 17, FontStyle.Bold, GraphicsUnit.Pixel))
                using (var format = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                    g.DrawString("R", font, Brushes.White, new RectangleF(0, 1, 32, 32), format);
                var handle = bmp.GetHicon();
                var icon = (Icon)Icon.FromHandle(handle).Clone();
                DestroyIcon(handle);
                return icon;
            }
        }

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        static extern bool DestroyIcon(IntPtr handle);
    }

    // ------------------------------------------------------------------ Settings window
    class SettingsForm : Form
    {
        readonly TextBox keyBox = new TextBox();
        readonly TextBox folderBox = new TextBox();
        readonly CheckBox autostartBox = new CheckBox();
        readonly Label testLabel = new Label();
        public Config Result;

        public SettingsForm(Config current)
        {
            Text = "Prevzem slik — nastavitve";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ShowInTaskbar = true;
            TopMost = true;
            Font = new Font("Segoe UI", 9f);
            ClientSize = new Size(560, 330);
            AutoScaleMode = AutoScaleMode.Font;

            var intro = new Label
            {
                Text = "Program pošilja rentgenske posnetke iz izbrane mape v kartoteko. Ključ naprave dobite v aplikaciji: "
                       + "Nastavitve → Slikovne naprave → + Dodaj napravo.",
                Location = new Point(16, 14),
                Size = new Size(528, 36),
            };
            var keyLabel = new Label { Text = "Ključ naprave", Location = new Point(16, 60), AutoSize = true };
            keyBox.Location = new Point(16, 80);
            keyBox.Size = new Size(528, 23);
            keyBox.Text = current.Key;

            var folderLabel = new Label { Text = "Mapa, v katero rentgenski program izvaža posnetke", Location = new Point(16, 114), AutoSize = true };
            folderBox.Location = new Point(16, 134);
            folderBox.Size = new Size(430, 23);
            folderBox.Text = current.Folder.Length > 0 ? current.Folder : "C:\\RTG-izvoz";
            var browse = new Button { Text = "Izberi …", Location = new Point(454, 133), Size = new Size(90, 25) };
            browse.Click += delegate
            {
                using (var dlg = new FolderBrowserDialog())
                {
                    dlg.Description = "Mapa za izvoz posnetkov";
                    if (Directory.Exists(folderBox.Text)) dlg.SelectedPath = folderBox.Text;
                    if (dlg.ShowDialog(this) == DialogResult.OK) folderBox.Text = dlg.SelectedPath;
                }
            };
            var folderHint = new Label
            {
                Text = "Poslane datoteke se premaknejo v podmapo »Poslano«. Mapa se ustvari, če je še ni.",
                Location = new Point(16, 162),
                AutoSize = true,
                ForeColor = Color.DimGray,
            };

            autostartBox.Text = "Zaženi ob prijavi v Windows";
            autostartBox.Location = new Point(16, 192);
            autostartBox.AutoSize = true;
            autostartBox.Checked = current.Autostart;

            var test = new Button { Text = "Preizkusi povezavo", Location = new Point(16, 228), Size = new Size(150, 28) };
            testLabel.Location = new Point(176, 233);
            testLabel.Size = new Size(368, 40);
            test.Click += delegate { Test(); };

            var save = new Button { Text = "Shrani", Location = new Point(368, 288), Size = new Size(85, 28) };
            var cancel = new Button { Text = "Prekliči", Location = new Point(459, 288), Size = new Size(85, 28), DialogResult = DialogResult.Cancel };
            save.Click += delegate { SaveAndClose(); };
            AcceptButton = save;
            CancelButton = cancel;

            Controls.AddRange(new Control[] { intro, keyLabel, keyBox, folderLabel, folderBox, browse, folderHint, autostartBox, test, testLabel, save, cancel });
        }

        string CleanKey()
        {
            return Regex.Replace(keyBox.Text ?? "", "\\s+", "");
        }

        void Test()
        {
            var key = CleanKey();
            if (!Api.ValidKey(key))
            {
                testLabel.ForeColor = Color.Firebrick;
                testLabel.Text = "Ključ ni pravilne oblike — kopirajte ga v celoti (začne se z img_).";
                return;
            }
            testLabel.ForeColor = Color.DimGray;
            testLabel.Text = "Preizkušam …";
            testLabel.Refresh();
            try
            {
                var body = new Dictionary<string, object>();
                body["action"] = "hello";
                body["version"] = Program.Version;
                body["folder"] = folderBox.Text.Trim();
                var r = new Api(key).Call(body);
                object practice, device;
                r.TryGetValue("practiceName", out practice);
                r.TryGetValue("deviceName", out device);
                testLabel.ForeColor = Color.SeaGreen;
                testLabel.Text = "✓ Povezano: " + practice + " (naprava »" + device + "«).";
            }
            catch (ApiException e)
            {
                testLabel.ForeColor = Color.Firebrick;
                testLabel.Text = e.Message;
            }
        }

        void SaveAndClose()
        {
            var key = CleanKey();
            var folder = folderBox.Text.Trim();
            if (!Api.ValidKey(key))
            {
                MessageBox.Show(this, "Prilepite ključ naprave iz aplikacije (začne se z img_).", "Prevzem slik", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (folder.Length == 0 || !Path.IsPathRooted(folder))
            {
                MessageBox.Show(this, "Izberite mapo za izvoz posnetkov.", "Prevzem slik", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            try
            {
                Directory.CreateDirectory(folder);
                Result = new Config { Key = key, Folder = folder, Autostart = autostartBox.Checked };
                Result.Save();
            }
            catch (Exception e)
            {
                MessageBox.Show(this, "Nastavitev ni bilo mogoče shraniti: " + e.Message, "Prevzem slik", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
            DialogResult = DialogResult.OK;
            Close();
        }
    }
}
