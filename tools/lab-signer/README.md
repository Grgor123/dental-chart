# Podpis izjav — signing the lab's statement in the app (migration 094)

A small Windows program that signs the statement for a custom-made device
(MDR Annex XIII) with the lab's qualified certificate (SIGEN-CA) from the
Windows certificate store, so the lab never downloads, signs in Acrobat and
uploads the PDF. See CLAUDE.md → "Lab orders (Laboratorij)".

- `PodpisIzjav.cs` is the whole program (C# 5, .NET Framework 4.8 — ships with
  Windows 10/11). `build.ps1` compiles it with Windows' own `csc.exe` into
  `docs/lab-signer/PodpisIzjav.exe`, which GitHub Pages serves once it is on
  `main`; the lab's statement box links to it.
- **First run, no arguments**: copies itself to `%LOCALAPPDATA%\PodpisIzjav\`
  and registers the `podpis-izjav://` link for this Windows user
  (`HKCU\Software\Classes\podpis-izjav`, no administrator rights).
  `PodpisIzjav.exe /odstrani` removes the registration.
- **Signing**: the app's "Podpiši s potrdilom" opens
  `podpis-izjav://podpis/?r=<request>&t=<one-time token>&p=<project ref>`.
  The program shows what is being signed, lets the lab pick a certificate
  (Windows' own window — qualified certificates with a private key first),
  sends the certificate chain to the `lab-sign` Edge Function, signs the
  SHA-256 hash it gets back (RSA PKCS#1 v1.5; Windows asks for the PIN /
  password of a protected key) and sends the signature. The server builds the
  PDF signature (CAdES, `ETSI.CAdES.detached`), checks it exactly like an
  uploaded file and completes the order. The private key never leaves Windows.
- Only Supabase projects in `AllowedProjects` may ask for a signature — **add
  the production project ref there and rebuild** when it exists.
- Log: `%LOCALAPPDATA%\PodpisIzjav\log.txt` (errors only).

The exe is not code-signed, so Windows SmartScreen warns on the first run
("Več informacij" → "Vseeno zaženi").
