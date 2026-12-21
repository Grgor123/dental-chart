// "Podpis izjav" — signs the statement for a custom-made device (MDR Annex
// XIII) in the dental app with the lab's qualified certificate (SIGEN-CA) from
// the Windows certificate store. No download / Acrobat / upload (migration 094,
// lab-sign Edge Function).
//
// Run once without arguments: it copies itself to %LOCALAPPDATA%\PodpisIzjav
// and registers the podpis-izjav:// link for this Windows user (no admin
// rights). In the app the lab clicks "Podpiši s potrdilom"; the browser opens
// podpis-izjav://podpis/?r=<request>&t=<one-time token>&p=<project>, and this
// program:
//   1. shows what is being signed (order, lab, practice, patient code, device),
//   2. lets the lab pick a certificate (Windows' own window),
//   3. sends the certificate chain; the server prepares the PDF and answers the
//      SHA-256 hash to sign,
//   4. signs it with the private key (Windows asks for the PIN / password if
//      the key is protected) and sends the signature back; the server builds
//      the PDF signature, checks it like an uploaded file and completes the order.
// The private key never leaves Windows; only the signature of one hash does.
//
// "PodpisIzjav.exe /odstrani" removes the link registration.
//
// C# 5 / .NET Framework 4.8 (ships with Windows 10/11). Build: build.ps1.

using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Podpis izjav")]
[assembly: AssemblyProduct("Podpis izjav")]
[assembly: AssemblyDescription("Podpis izjave za pripomoček po meri s kvalificiranim potrdilom")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace PodpisIzjav
{
    static class Program
    {
        const string Title = "Podpis izjav";
        const string Scheme = "podpis-izjav";
        // Only these Supabase projects may ask for a signature — a link from any
        // other web page is refused (it could make the lab sign something else).
        static readonly string[] AllowedProjects = { "aqubyxhudwxhfkhihgtk" };
        const string OidQcStatements = "1.3.6.1.5.5.7.1.3";

        static string InstallDir
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PodpisIzjav"); }
        }

        [STAThread]
        static void Main(string[] args)
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            try
            {
                if (args.Length == 0) Install();
                else if (args[0].Equals("/odstrani", StringComparison.OrdinalIgnoreCase)) Uninstall();
                else if (args[0].StartsWith(Scheme + ":", StringComparison.OrdinalIgnoreCase)) new Signing(args[0]).Run();
                else Info("Program odprete iz aplikacije (gumb »Podpiši s potrdilom« pri nalogu).");
            }
            catch (Exception e)
            {
                Log("Napaka: " + e);
                Error("Prišlo je do napake: " + e.Message);
            }
        }

        // ------------------------------------------------------------ install
        static void Install()
        {
            Directory.CreateDirectory(InstallDir);
            string target = Path.Combine(InstallDir, "PodpisIzjav.exe");
            string self = Application.ExecutablePath;
            if (!string.Equals(Path.GetFullPath(self), Path.GetFullPath(target), StringComparison.OrdinalIgnoreCase))
            {
                File.Copy(self, target, true);
            }
            using (var key = Registry.CurrentUser.CreateSubKey("Software\\Classes\\" + Scheme))
            {
                key.SetValue("", "URL:Podpis izjav");
                key.SetValue("URL Protocol", "");
                using (var icon = key.CreateSubKey("DefaultIcon")) icon.SetValue("", "\"" + target + "\",0");
                using (var cmd = key.CreateSubKey("shell\\open\\command")) cmd.SetValue("", "\"" + target + "\" \"%1\"");
            }
            Log("Nameščeno v " + target);
            Info("Program »Podpis izjav« je pripravljen.\n\n" +
                 "V aplikaciji pri nalogu kliknite »Podpiši s potrdilom«. Brskalnik vas vpraša, ali naj odpre program " +
                 "»Podpis izjav« — potrdite (označite lahko, da to vedno dovoli).\n\n" +
                 "Program se odpre sam, ko podpisujete; zdaj ga lahko zaprete.");
        }

        static void Uninstall()
        {
            Registry.CurrentUser.DeleteSubKeyTree("Software\\Classes\\" + Scheme, false);
            Info("Povezava podpis-izjav:// je odstranjena. Mapo " + InstallDir + " lahko izbrišete.");
        }

        // ------------------------------------------------------------ signing
        class Signing
        {
            readonly string requestId, token, endpoint;

            public Signing(string link)
            {
                var r = Regex.Match(link, "[?&]r=([0-9a-fA-F-]{36})");
                var t = Regex.Match(link, "[?&]t=([A-Za-z0-9_-]{20,100})");
                var p = Regex.Match(link, "[?&]p=([a-z0-9]{10,40})");
                if (!r.Success || !t.Success || !p.Success) throw new Exception("Povezava za podpis ni veljavna.");
                if (Array.IndexOf(AllowedProjects, p.Groups[1].Value) < 0)
                    throw new Exception("Povezava ni iz aplikacije za ordinacije — ne podpisujem.");
                requestId = r.Groups[1].Value;
                token = t.Groups[1].Value;
                endpoint = "https://" + p.Groups[1].Value + ".supabase.co/functions/v1/lab-sign";
            }

            public void Run()
            {
                var info = Call("info", null);
                string text =
                    "Podpisali boste izjavo za medicinski pripomoček, izdelan po meri.\n\n" +
                    "Nalog:\t\t" + Str(info, "orderNumber") + "\n" +
                    "Laboratorij:\t" + Str(info, "labName") + "\n" +
                    "Ordinacija:\t" + Str(info, "clinicName") + "\n" +
                    "Pacient:\t\t" + Str(info, "patientCode") + "\n" +
                    "Pripomoček:\t" + Str(info, "device") + "\n\n" +
                    "Nadaljujte in izberite svoje kvalificirano potrdilo (SIGEN-CA).";
                if (MessageBox.Show(text, Title, MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK)
                {
                    Cancel("Podpisovanje je preklicano.");
                    return;
                }

                while (true)
                {
                    X509Certificate2 cert = PickCertificate();
                    if (cert == null) { Cancel("Potrdilo ni izbrano — podpisovanje je preklicano."); return; }

                    Dictionary<string, object> prepared;
                    try
                    {
                        var extra = new Dictionary<string, object>();
                        extra["chain"] = ChainOf(cert);
                        prepared = Call("prepare", extra);
                    }
                    catch (ApiException e)
                    {
                        if (e.Retry && MessageBox.Show(e.Message + "\n\nIzberete drugo potrdilo?", Title, MessageBoxButtons.YesNo,
                                MessageBoxIcon.Warning) == DialogResult.Yes) continue;
                        Cancel(e.Message);
                        if (!e.Retry) Error(e.Message);
                        return;
                    }

                    byte[] signature;
                    try
                    {
                        signature = SignHash(cert, Convert.FromBase64String(Str(prepared, "hash")));
                    }
                    catch (Exception e)
                    {
                        Log("Podpis: " + e);
                        string msg = "Podpis s potrdilom ni uspel: " + e.Message;
                        Cancel(msg);
                        Error(msg);
                        return;
                    }

                    var body = new Dictionary<string, object>();
                    body["signature"] = Convert.ToBase64String(signature);
                    var result = Call("finish", body);
                    if (result.ContainsKey("ok") && result["ok"] is bool && (bool)result["ok"])
                    {
                        Info("✓ Izjava je podpisana.\n\nPodpisnik: " + Str(result, "signerName") +
                             "\n\nNalog je zaključen — vrnite se v aplikacijo.");
                    }
                    else
                    {
                        var problems = new List<string>();
                        object list;
                        if (result.TryGetValue("problems", out list) && list is System.Collections.ArrayList)
                            foreach (var x in (System.Collections.ArrayList)list) problems.Add("• " + x);
                        Error("Izjava ni sprejeta:\n\n" + string.Join("\n", problems));
                    }
                    return;
                }
            }

            void Cancel(string message)
            {
                try
                {
                    var b = new Dictionary<string, object>();
                    b["message"] = message;
                    Call("cancel", b);
                }
                catch (Exception e) { Log("Preklic: " + e.Message); }
            }

            Dictionary<string, object> Call(string action, Dictionary<string, object> extra)
            {
                var body = extra ?? new Dictionary<string, object>();
                body["action"] = action;
                body["requestId"] = requestId;
                body["token"] = token;
                var json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
                string payload = json.Serialize(body);
                var req = (HttpWebRequest)WebRequest.Create(endpoint);
                req.Method = "POST";
                req.ContentType = "application/json";
                req.Timeout = 60000;
                req.UserAgent = "PodpisIzjav/1.0";
                byte[] bytes = Encoding.UTF8.GetBytes(payload);
                using (var s = req.GetRequestStream()) s.Write(bytes, 0, bytes.Length);
                string text;
                int status;
                try
                {
                    using (var resp = (HttpWebResponse)req.GetResponse())
                    using (var r = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                    {
                        text = r.ReadToEnd();
                        status = (int)resp.StatusCode;
                    }
                }
                catch (WebException e)
                {
                    var resp = e.Response as HttpWebResponse;
                    if (resp == null) throw new Exception("Strežnik ni dosegljiv (" + e.Message + ").");
                    using (var r = new StreamReader(resp.GetResponseStream(), Encoding.UTF8)) text = r.ReadToEnd();
                    status = (int)resp.StatusCode;
                }
                Dictionary<string, object> data;
                try { data = json.Deserialize<Dictionary<string, object>>(text) ?? new Dictionary<string, object>(); }
                catch { data = new Dictionary<string, object>(); }
                if (status >= 400 || data.ContainsKey("error"))
                {
                    string msg = data.ContainsKey("error") ? Convert.ToString(data["error"]) : "Napaka strežnika (" + status + ").";
                    // 409 on "prepare" = this certificate isn't accepted → offer another one.
                    throw new ApiException(msg, action == "prepare" && status == 409);
                }
                return data;
            }
        }

        class ApiException : Exception
        {
            public readonly bool Retry;
            public ApiException(string message, bool retry) : base(message) { Retry = retry; }
        }

        // ------------------------------------------------------------ certificates
        static X509Certificate2 PickCertificate()
        {
            var store = new X509Store(StoreName.My, StoreLocation.CurrentUser);
            store.Open(OpenFlags.ReadOnly | OpenFlags.OpenExistingOnly);
            try
            {
                var usable = new X509Certificate2Collection();
                var qualified = new X509Certificate2Collection();
                DateTime now = DateTime.Now;
                foreach (var c in store.Certificates)
                {
                    if (!c.HasPrivateKey || c.NotBefore > now || c.NotAfter < now) continue;
                    if (!CanSign(c)) continue;
                    usable.Add(c);
                    if (c.Extensions[OidQcStatements] != null) qualified.Add(c);
                }
                var list = qualified.Count > 0 ? qualified : usable;
                if (list.Count == 0)
                {
                    Error("Na tem računalniku (za tega uporabnika Windows) ni veljavnega potrdila z zasebnim ključem.\n\n" +
                          "Uvozite svoje potrdilo SIGEN-CA (datoteka .p12 / .pfx: dvoklik nanjo in sledite čarovniku) ali " +
                          "vstavite kartico s potrdilom, nato v aplikaciji kliknite »Podpiši« znova.");
                    return null;
                }
                var picked = X509Certificate2UI.SelectFromCollection(list, Title,
                    "Izberite svoje kvalificirano potrdilo (SIGEN-CA) za podpis izjave:", X509SelectionFlag.SingleSelection);
                return picked.Count > 0 ? picked[0] : null;
            }
            finally { store.Close(); }
        }

        static bool CanSign(X509Certificate2 c)
        {
            foreach (var ext in c.Extensions)
            {
                var ku = ext as X509KeyUsageExtension;
                if (ku != null)
                    return (ku.KeyUsages & (X509KeyUsageFlags.DigitalSignature | X509KeyUsageFlags.NonRepudiation)) != 0;
            }
            return true;
        }

        /// <summary>The certificate and its issuers (base64 DER), signer first.</summary>
        static string[] ChainOf(X509Certificate2 cert)
        {
            var chain = new X509Chain();
            chain.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
            chain.ChainPolicy.VerificationFlags = X509VerificationFlags.AllowUnknownCertificateAuthority;
            chain.Build(cert);
            var list = new List<string>();
            list.Add(Convert.ToBase64String(cert.RawData));
            foreach (var el in chain.ChainElements)
            {
                if (el.Certificate.Thumbprint == cert.Thumbprint) continue;
                if (list.Count >= 6) break;
                list.Add(Convert.ToBase64String(el.Certificate.RawData));
            }
            return list.ToArray();
        }

        /// <summary>RSA PKCS#1 v1.5 signature of a SHA-256 hash with the certificate's private key.</summary>
        static byte[] SignHash(X509Certificate2 cert, byte[] hash)
        {
            if (hash.Length != 32) throw new Exception("Napačna dolžina zgoščene vrednosti.");
            RSA rsa = cert.GetRSAPrivateKey();
            if (rsa == null) throw new Exception("Potrdilo nima ključa RSA.");
            var csp = rsa as RSACryptoServiceProvider;
            try
            {
                return rsa.SignHash(hash, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            }
            catch (CryptographicException)
            {
                // A key in the old "Microsoft Base/Enhanced Cryptographic Provider"
                // can't do SHA-256 there; the same key opened through the AES
                // provider (type 24) can.
                if (csp == null || csp.CspKeyContainerInfo.ProviderType != 1) throw;
                var info = csp.CspKeyContainerInfo;
                var p = new CspParameters(24)
                {
                    KeyContainerName = info.KeyContainerName,
                    KeyNumber = (int)info.KeyNumber,
                    Flags = CspProviderFlags.UseExistingKey | (info.MachineKeyStore ? CspProviderFlags.UseMachineKeyStore : 0),
                };
                using (var aes = new RSACryptoServiceProvider(p))
                {
                    return aes.SignHash(hash, CryptoConfig.MapNameToOID("SHA256"));
                }
            }
        }

        // ------------------------------------------------------------ helpers
        static string Str(Dictionary<string, object> d, string key)
        {
            object v;
            return d.TryGetValue(key, out v) && v != null ? Convert.ToString(v) : "";
        }

        static void Info(string text) { MessageBox.Show(text, Title, MessageBoxButtons.OK, MessageBoxIcon.Information); }
        static void Error(string text) { MessageBox.Show(text, Title, MessageBoxButtons.OK, MessageBoxIcon.Warning); }

        static void Log(string line)
        {
            try
            {
                Directory.CreateDirectory(InstallDir);
                File.AppendAllText(Path.Combine(InstallDir, "log.txt"), DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + line + "\r\n", Encoding.UTF8);
            }
            catch { }
        }
    }
}
