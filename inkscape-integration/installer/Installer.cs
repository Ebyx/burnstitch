using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using System.Xml;

[assembly: AssemblyTitle("BurnStitch Setup")]
[assembly: AssemblyDescription("BurnStitch — Instalare Inkscape & Studio Laser/Broderie")]
[assembly: AssemblyProduct("BurnStitch")]
[assembly: AssemblyVersion("1.4.0.0")]
[assembly: AssemblyFileVersion("1.4.0.0")]

namespace BurnStitchSetup
{
    static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        static int Main(string[] args)
        {
            if (args != null && args.Length > 0 && args[0] == "--verify")
            {
                return VerifyEmbeddedPayload();
            }

            try { SetProcessDPIAware(); } catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new InstallerForm());
            return 0;
        }

        private static int VerifyEmbeddedPayload()
        {
            try
            {
                Assembly asm = Assembly.GetExecutingAssembly();
                using (Stream s = asm.GetManifestResourceStream("burnstitch_payload.zip"))
                {
                    if (s == null) return 2;
                    using (ZipArchive zip = new ZipArchive(s, ZipArchiveMode.Read))
                    {
                        bool hasIndex = false, hasServerJs = false, hasServerPy = false, hasLaserExt = false;
                        foreach (ZipArchiveEntry entry in zip.Entries)
                        {
                            string n = entry.FullName.Replace('\\', '/');
                            if (n == "index.html") hasIndex = true;
                            if (n == "server.js") hasServerJs = true;
                            if (n == "server.py") hasServerPy = true;
                            if (n == "inkscape-integration/extensions/burnstitch_laser.py") hasLaserExt = true;
                        }
                        if (!hasIndex || !hasServerJs || !hasServerPy || !hasLaserExt) return 3;
                        Console.WriteLine("OK: " + zip.Entries.Count + " files verified inside BurnStitch_Setup.exe");
                        return 0;
                    }
                }
            }
            catch
            {
                return 1;
            }
        }
    }

    public class InstallerForm : Form
    {
        private TextBox txtInstallDir;
        private Button btnBrowse;
        private CheckBox chkExtensions;
        private CheckBox chkIllustrator;
        private CheckBox chkTemplate;
        private CheckBox chkDesktop;
        private Label lblInkscapeStatus;
        private ProgressBar progressBar;
        private TextBox txtLog;
        private Button btnInstall;
        private Button btnClose;
        private List<string> detectedInkscapeDirs;

        public InstallerForm()
        {
            Text = "BurnStitch — Instalare Inkscape & Studio Laser/Broderie";
            Size = new Size(620, 560);
            MinimumSize = new Size(580, 520);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            BackColor = Color.FromArgb(15, 21, 32);
            ForeColor = Color.FromArgb(226, 232, 240);
            Font = new Font("Segoe UI", 9.5f);

            BuildUi();
            RefreshInkscapeDetection();
        }

        private void BuildUi()
        {
            // Header panel
            Panel header = new Panel();
            header.Dock = DockStyle.Top;
            header.Height = 74;
            header.BackColor = Color.FromArgb(22, 30, 46);
            header.Padding = new Padding(18, 12, 18, 10);

            Label lblTitle = new Label();
            lblTitle.Text = "BurnStitch — Instalare Automata pentru Inkscape";
            lblTitle.Font = new Font("Segoe UI", 13.5f, FontStyle.Bold);
            lblTitle.ForeColor = Color.FromArgb(249, 115, 22);
            lblTitle.AutoSize = true;
            lblTitle.Location = new Point(18, 12);

            Label lblSub = new Label();
            lblSub.Text = "Panou Laser (Mecpow X5 Pro / GRBL USB, Auto-Sync Ctrl+S) + Broderie (Elna 830L) + Profil Illustrator";
            lblSub.Font = new Font("Segoe UI", 8.8f);
            lblSub.ForeColor = Color.FromArgb(148, 163, 184);
            lblSub.AutoSize = true;
            lblSub.Location = new Point(19, 43);

            header.Controls.Add(lblTitle);
            header.Controls.Add(lblSub);
            Controls.Add(header);

            int y = 90;

            // Detected Inkscape status
            lblInkscapeStatus = new Label();
            lblInkscapeStatus.Location = new Point(18, y);
            lblInkscapeStatus.Size = new Size(566, 38);
            lblInkscapeStatus.ForeColor = Color.FromArgb(134, 239, 172);
            lblInkscapeStatus.Font = new Font("Segoe UI", 9f);
            Controls.Add(lblInkscapeStatus);
            y += 46;

            // Install folder row
            Label lblDir = new Label();
            lblDir.Text = "Folder instalare BurnStitch (nu necesita drepturi de Administrator):";
            lblDir.Location = new Point(18, y);
            lblDir.AutoSize = true;
            lblDir.ForeColor = Color.FromArgb(203, 213, 225);
            Controls.Add(lblDir);
            y += 22;

            string defaultDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "BurnStitch"
            );

            txtInstallDir = new TextBox();
            txtInstallDir.Text = defaultDir;
            txtInstallDir.Location = new Point(18, y);
            txtInstallDir.Size = new Size(466, 26);
            txtInstallDir.BackColor = Color.FromArgb(11, 15, 23);
            txtInstallDir.ForeColor = Color.FromArgb(226, 232, 240);
            txtInstallDir.BorderStyle = BorderStyle.FixedSingle;
            Controls.Add(txtInstallDir);

            btnBrowse = new Button();
            btnBrowse.Text = "Alege...";
            btnBrowse.Location = new Point(492, y - 1);
            btnBrowse.Size = new Size(92, 26);
            btnBrowse.FlatStyle = FlatStyle.Flat;
            btnBrowse.BackColor = Color.FromArgb(36, 48, 68);
            btnBrowse.ForeColor = Color.White;
            btnBrowse.FlatAppearance.BorderColor = Color.FromArgb(59, 75, 102);
            btnBrowse.Click += OnBrowseClick;
            Controls.Add(btnBrowse);
            y += 38;

            // Checkboxes
            chkExtensions = MakeCheck("Instaleaza extensiile BurnStitch in Inkscape (Panou Laser 1-clic Ctrl+S + Elna 830L)", true, y);
            y += 26;
            chkIllustrator = MakeCheck("Activeaza scurtaturi Adobe Illustrator + navigare Touchpad (cu backup automat .bak)", true, y);
            y += 26;
            chkTemplate = MakeCheck("Instaleaza sablonul implicit 600x600 mm (straturi Gravare + Taiere)", true, y);
            y += 26;
            chkDesktop = MakeCheck("Creeaza scurtatura \"BurnStitch\" pe Desktop", true, y);
            y += 34;

            // Progress bar
            progressBar = new ProgressBar();
            progressBar.Location = new Point(18, y);
            progressBar.Size = new Size(566, 16);
            progressBar.Minimum = 0;
            progressBar.Maximum = 100;
            Controls.Add(progressBar);
            y += 24;

            // Log output
            txtLog = new TextBox();
            txtLog.Location = new Point(18, y);
            txtLog.Size = new Size(566, 128);
            txtLog.Multiline = true;
            txtLog.ReadOnly = true;
            txtLog.ScrollBars = ScrollBars.Vertical;
            txtLog.BackColor = Color.FromArgb(11, 15, 23);
            txtLog.ForeColor = Color.FromArgb(203, 213, 225);
            txtLog.Font = new Font("Consolas", 8.5f);
            txtLog.BorderStyle = BorderStyle.FixedSingle;
            Controls.Add(txtLog);
            y += 140;

            // Action buttons
            btnInstall = new Button();
            btnInstall.Text = "Instaleaza BurnStitch";
            btnInstall.Location = new Point(342, y);
            btnInstall.Size = new Size(148, 34);
            btnInstall.FlatStyle = FlatStyle.Flat;
            btnInstall.BackColor = Color.FromArgb(234, 88, 12);
            btnInstall.ForeColor = Color.White;
            btnInstall.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
            btnInstall.FlatAppearance.BorderColor = Color.FromArgb(249, 115, 22);
            btnInstall.Click += OnInstallClick;
            Controls.Add(btnInstall);

            btnClose = new Button();
            btnClose.Text = "Inchide";
            btnClose.Location = new Point(498, y);
            btnClose.Size = new Size(86, 34);
            btnClose.FlatStyle = FlatStyle.Flat;
            btnClose.BackColor = Color.FromArgb(36, 48, 68);
            btnClose.ForeColor = Color.White;
            btnClose.FlatAppearance.BorderColor = Color.FromArgb(59, 75, 102);
            btnClose.Click += delegate { Close(); };
            Controls.Add(btnClose);
        }

        private CheckBox MakeCheck(string text, bool isChecked, int y)
        {
            CheckBox cb = new CheckBox();
            cb.Text = text;
            cb.Checked = isChecked;
            cb.Location = new Point(18, y);
            cb.Size = new Size(566, 22);
            cb.ForeColor = Color.FromArgb(226, 232, 240);
            Controls.Add(cb);
            return cb;
        }

        private void Log(string msg)
        {
            txtLog.AppendText(msg + Environment.NewLine);
            txtLog.SelectionStart = txtLog.Text.Length;
            txtLog.ScrollToCaret();
            Application.DoEvents();
        }

        private List<string> FindInkscapeProfileDirs()
        {
            List<string> dirs = new List<string>();
            try
            {
                string localPkgs = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Packages"
                );
                if (Directory.Exists(localPkgs))
                {
                    foreach (string pkg in Directory.GetDirectories(localPkgs, "*Inkscape*"))
                    {
                        string roam = Path.Combine(pkg, "LocalCache", "Roaming", "inkscape");
                        if (Directory.Exists(roam))
                        {
                            dirs.Add(roam);
                        }
                    }
                }
            }
            catch { }

            string classic = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "inkscape"
            );
            if (Directory.Exists(classic) && !dirs.Contains(classic))
            {
                dirs.Add(classic);
            }
            return dirs;
        }

        private void RefreshInkscapeDetection()
        {
            detectedInkscapeDirs = FindInkscapeProfileDirs();
            if (detectedInkscapeDirs.Count > 0)
            {
                lblInkscapeStatus.ForeColor = Color.FromArgb(134, 239, 172);
                lblInkscapeStatus.Text = "Inkscape detectat (" + detectedInkscapeDirs.Count + " profil): " + detectedInkscapeDirs[0];
            }
            else
            {
                lblInkscapeStatus.ForeColor = Color.FromArgb(253, 224, 71);
                lblInkscapeStatus.Text = "Profil Inkscape negasit inca — se va crea automat %APPDATA%\\inkscape (sau deschide Inkscape o data inainte).";
            }
        }

        private void OnBrowseClick(object sender, EventArgs e)
        {
            using (FolderBrowserDialog fbd = new FolderBrowserDialog())
            {
                fbd.Description = "Alege folderul unde se instaleaza BurnStitch";
                fbd.SelectedPath = txtInstallDir.Text;
                if (fbd.ShowDialog(this) == DialogResult.OK && !string.IsNullOrEmpty(fbd.SelectedPath))
                {
                    txtInstallDir.Text = fbd.SelectedPath;
                }
            }
        }

        private void OnInstallClick(object sender, EventArgs e)
        {
            string targetDir = txtInstallDir.Text.Trim();
            if (string.IsNullOrEmpty(targetDir))
            {
                MessageBox.Show(this, "Alege un folder valid pentru instalare.", "BurnStitch", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            btnInstall.Enabled = false;
            btnBrowse.Enabled = false;
            txtLog.Clear();
            progressBar.Value = 5;

            try
            {
                // 1. Extract embedded BurnStitch payload
                Log("1. Extragere aplicatie BurnStitch in: " + targetDir);
                Directory.CreateDirectory(targetDir);
                ExtractEmbeddedZip(targetDir);
                progressBar.Value = 45;

                // 2. Locate or prepare Inkscape profile directories
                List<string> inkDirs = FindInkscapeProfileDirs();
                if (inkDirs.Count == 0)
                {
                    string fallbackClassic = Path.Combine(
                        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                        "inkscape"
                    );
                    Directory.CreateDirectory(fallbackClassic);
                    inkDirs.Add(fallbackClassic);
                    Log("   [INFO] Creat folder profil Inkscape: " + fallbackClassic);
                }

                string integrationSrc = Path.Combine(targetDir, "inkscape-integration");
                Encoding utf8NoBom = new UTF8Encoding(false);

                foreach (string inkDir in inkDirs)
                {
                    Log("2. Configurare profil Inkscape: " + inkDir);

                    if (chkExtensions.Checked)
                    {
                        string extDst = Path.Combine(inkDir, "extensions");
                        Directory.CreateDirectory(extDst);
                        string[] extFiles = new string[]
                        {
                            "burnstitch_laser.inx",
                            "burnstitch_laser.py",
                            "burnstitch_elna.inx",
                            "burnstitch_elna.py"
                        };
                        foreach (string fn in extFiles)
                        {
                            string srcFile = Path.Combine(integrationSrc, "extensions", fn);
                            if (File.Exists(srcFile))
                            {
                                File.Copy(srcFile, Path.Combine(extDst, fn), true);
                            }
                        }
                        // Save exact BurnStitch folder path so Inkscape always finds server.js / server.py
                        File.WriteAllText(Path.Combine(extDst, "burnstitch_path.txt"), targetDir, utf8NoBom);
                        Log("   [OK] Extensii BurnStitch + burnstitch_path.txt instalate.");
                    }

                    if (chkTemplate.Checked)
                    {
                        string tplDstDir = Path.Combine(inkDir, "templates");
                        Directory.CreateDirectory(tplDstDir);
                        string tplDst = Path.Combine(tplDstDir, "default.svg");
                        BackupOnce(tplDst, tplDst + ".bak");
                        File.Copy(Path.Combine(integrationSrc, "templates", "default.svg"), tplDst, true);
                        Log("   [OK] Sablon implicit 600x600 mm (Gravare + Taiere) instalat.");
                    }

                    if (chkIllustrator.Checked)
                    {
                        string keysDstDir = Path.Combine(inkDir, "keys");
                        Directory.CreateDirectory(keysDstDir);
                        string keysDst = Path.Combine(keysDstDir, "default.xml");
                        BackupOnce(keysDst, keysDst + ".bak");
                        File.Copy(Path.Combine(integrationSrc, "keys", "default.xml"), keysDst, true);
                        Log("   [OK] Scurtaturi Adobe Illustrator instalate (keys\\default.xml).");

                        string prefsPath = Path.Combine(inkDir, "preferences.xml");
                        if (File.Exists(prefsPath))
                        {
                            PatchInkscapePreferences(prefsPath);
                            Log("   [OK] Activat profilul Illustrator + Touchpad (2 degete = Pan, Pinch = Zoom).");
                        }
                        else
                        {
                            Log("   [INFO] preferences.xml nu exista inca; va fi preluat automat de Inkscape.");
                        }
                    }
                }
                progressBar.Value = 80;

                // 3. Patch Ink/Stitch tooltips if present
                try
                {
                    string patcherPy = Path.Combine(integrationSrc, "actualizeaza_explicatii_inkstitch.py");
                    if (File.Exists(patcherPy))
                    {
                        ProcessStartInfo psi = new ProcessStartInfo("python", "\"" + patcherPy + "\"");
                        psi.UseShellExecute = false;
                        psi.CreateNoWindow = true;
                        psi.RedirectStandardOutput = true;
                        using (Process p = Process.Start(psi))
                        {
                            if (p != null)
                            {
                                p.WaitForExit(4000);
                                string outTxt = p.StandardOutput.ReadToEnd().Trim();
                                if (!string.IsNullOrEmpty(outTxt)) Log("3. Ink/Stitch: " + outTxt.Replace("\r\n", " | "));
                            }
                        }
                    }
                }
                catch { }
                progressBar.Value = 90;

                // 4. Desktop shortcut
                if (chkDesktop.Checked)
                {
                    CreateDesktopShortcut(targetDir);
                    Log("4. [OK] Scurtatura \"BurnStitch\" creata pe Desktop.");
                }

                progressBar.Value = 100;
                Log("");
                Log("=== INSTALARE COMPLETA! ===");
                Log("Reporneste Inkscape si foloseste meniul: Extensions -> BurnStitch -> Panou Laser.");

                MessageBox.Show(
                    this,
                    "BurnStitch a fost instalat cu succes!\n\n" +
                    "Folder: " + targetDir + "\n\n" +
                    "Reporneste Inkscape si vei avea imediat meniul:\n" +
                    "Extensions -> BurnStitch -> Panou Laser (Auto-Sync Ctrl+S)\n\n" +
                    "Functioneaza si fara Node.js (foloseste automat Python-ul integrat din Inkscape)!",
                    "BurnStitch — Instalare Completa",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information
                );
            }
            catch (Exception ex)
            {
                Log("[EROARE] " + ex.Message);
                MessageBox.Show(this, "A aparut o eroare la instalare:\n" + ex.Message, "Eroare BurnStitch", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally
            {
                btnInstall.Enabled = true;
                btnBrowse.Enabled = true;
            }
        }

        private void ExtractEmbeddedZip(string targetDir)
        {
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream stream = asm.GetManifestResourceStream("burnstitch_payload.zip"))
            {
                if (stream == null) throw new Exception("Lipseste pachetul intern burnstitch_payload.zip.");
                using (ZipArchive zip = new ZipArchive(stream, ZipArchiveMode.Read))
                {
                    int count = 0;
                    foreach (ZipArchiveEntry entry in zip.Entries)
                    {
                        string rel = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                        if (string.IsNullOrEmpty(entry.Name) || rel.EndsWith(Path.DirectorySeparatorChar.ToString()))
                        {
                            Directory.CreateDirectory(Path.Combine(targetDir, rel));
                            continue;
                        }
                        string destPath = Path.Combine(targetDir, rel);
                        string parent = Path.GetDirectoryName(destPath);
                        if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                        entry.ExtractToFile(destPath, true);
                        count++;
                    }
                    Log("   [OK] Extrase " + count + " fisiere BurnStitch.");
                }
            }
        }

        private static void BackupOnce(string filePath, string backupPath)
        {
            if (File.Exists(filePath) && !File.Exists(backupPath))
            {
                File.Copy(filePath, backupPath, true);
            }
        }

        private static void PatchInkscapePreferences(string prefsPath)
        {
            BackupOnce(prefsPath, prefsPath + ".burnstitch.bak");
            XmlDocument doc = new XmlDocument();
            doc.Load(prefsPath);

            XmlNode opts = doc.SelectSingleNode("//group[@id='options']");
            if (opts == null) return;

            XmlElement kb = opts.SelectSingleNode("group[@id='kbshortcuts']") as XmlElement;
            if (kb == null)
            {
                kb = doc.CreateElement("group");
                kb.SetAttribute("id", "kbshortcuts");
                opts.AppendChild(kb);
            }
            kb.SetAttribute("shortcutfile", "default.xml");
            kb.SetAttribute("modifiers", "1");

            XmlElement scr = opts.SelectSingleNode("group[@id='scrolling']") as XmlElement;
            if (scr == null)
            {
                scr = doc.CreateElement("group");
                scr.SetAttribute("id", "scrolling");
                opts.AppendChild(scr);
            }
            scr.SetAttribute("wheelzooms", "0");

            doc.Save(prefsPath);
        }

        private static void CreateDesktopShortcut(string installDir)
        {
            string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            string lnkPath = Path.Combine(desktop, "BurnStitch.lnk");
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) return;
            object shell = Activator.CreateInstance(shellType);
            object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
            Type scType = shortcut.GetType();
            scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { Path.Combine(installDir, "start.bat") });
            scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { installDir });
            scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { "BurnStitch — Studio Laser & Broderie" });
            scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
        }
    }
}
