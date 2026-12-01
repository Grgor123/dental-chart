# Prevzem slik — imaging helper (imaging step 2)

A small Windows tray program for the PC that runs the X-ray software
(CLINIVIEW, or any program that can export images to a folder). It watches one
folder and sends each new file to the app's `imaging-device` Edge Function
(migration 077). The app decides which patient the file belongs to. See
CLAUDE.md → "X-ray software helper".

- `PrevzemSlik.cs` is the whole program. It targets C# 5 and .NET Framework 4.8,
  which ship with every Windows 10/11, so nothing else needs installing.
- `build.ps1` compiles it with Windows' own `csc.exe` into
  `docs/imaging-helper/PrevzemSlik.exe`. GitHub Pages serves that file once it
  is on `main`, and Nastavitve → Slikovne naprave links to it.
- `make-test-dicom.mjs` makes a test DICOM with any patient name and birth
  date, for testing without CLINIVIEW.

The program keeps its settings in `%APPDATA%\PrevzemSlik\config.json`, with
the device key encrypted for the Windows user (DPAPI), and writes a log to
`log.txt` in the same folder. "Zaženi ob prijavi v Windows" adds an `HKCU\…\Run`
entry, which needs no administrator rights. Sent files move to
`<folder>\Poslano\<date>\`.

The exe is not code-signed, so Windows SmartScreen warns on the first run
("Več informacij" → "Vseeno zaženi").
