# The Windows installer – for the developer / supplier

Goal: the client PC needs **only** a double-click on `RestroBill-Setup.exe`. No Node, pnpm, NSSM, PowerShell, Command Prompt
or GitHub on the client PC. Everything below is built and tested by GitHub Actions on `windows-latest`.

## What the client gets

| Where | What |
|---|---|
| `C:\Program Files\RestroBill\` | the program: `node\node.exe` (portable Node 22), `app\` (server, screens, production `node_modules` with the **Windows** `better-sqlite3`), `tools\nssm.exe`, `RestroBill.exe` (shortcut launcher), `RestroBillDoctor.exe` |
| `C:\ProgramData\RestroBill\` | **all data**: `restrobill.db`, `.env` (secret keys + port), `logs\`, `backups\`, `updates\`. Never touched by an update or an uninstall |
| Windows service `RestroBill` | starts at boot, restarts by itself after a crash (NSSM) |
| Firewall rule `RestroBill (local network)` | the app's port, **local network only** (not the internet) |
| Desktop + Start menu | RestroBill Admin · POS (Cashier) · Kitchen - Waiter link (staff link + QR) · RestroBill Doctor |

The installer asks for administrator permission by itself (UAC) and shows **one page with an Install button**.
Port 3000 busy? The installer picks the next free port (3001…) and everything (shortcuts, firewall) follows it.
Windows 10 (1809+) and 11, 64-bit only; anything else gets a clear message.

## First run (the wizard)
After install `/admin/welcome` opens in a clean window: **new PIN (forced, 0000 is refused)** → restaurant name → printer
(opens Printer Setup when this version has it) → optional cloud pairing code → **staff link + QR** with the "Add to Home screen"
hint. Logging in as an administrator who still has the default PIN always leads back to the wizard.

## RestroBill Doctor
Double-click **RestroBill Doctor** (asks for administrator permission). Big green/yellow/red lines: service running, port open,
database healthy, disk space, printer (optional real test page), cloud reachable, WhatsApp. **Save report** writes
`RestroBill-Doctor-Report.txt` (data folder + Public Desktop) for support. **Auto-fix** restarts the service and re-opens the firewall rule.
It runs by itself (not inside the service) so it works even when the service is dead. The Doctor endpoints in the app only answer
`127.0.0.1` with the secret `DOCTOR_KEY` from `.env`.

## Backups
Daily automatic backup of the database (kept: last **30**), plus **Admin → System → Back up now** and **Restore**.
Restore first saves today's data as a "safety" copy, checks the chosen file is a healthy RestroBill database, puts it next to the
live database and restarts the app (the service wrapper starts it again); the swap happens before the database opens.

## Updates without commands (and without a private repo)
**Admin → System → Update now.** The app downloads from a *manifest address*, not from GitHub's API:

* `manifest.json` – version, notes, package address, **SHA-256** and size of the package
* `manifest.json.sig` – **Ed25519 signature** of the exact bytes of `manifest.json`
* `restrobill-update-<version>.tgz` – the package (the `app\` folder)

The signature is verified **first**, with the public key built into the installer; a wrong/changed manifest is refused and the owner
is told. Then the package is downloaded, its SHA-256 and size are checked, and the **updater** runs outside the service (Windows
task scheduler, as SYSTEM): stop service → copy the database files → unpack next to the old program → swap folders → start →
wait until the app answers. **If it does not answer: the old program folder and the old database are put back and the service is started again.** The result
shows in Admin → System.

Where do the three files live? Anywhere on **https** (a public release, a public storage bucket, your cloud server's static files).
A client PC never needs to read a private repository. The address is baked into the installer (`UPDATE_MANIFEST_URL`
repository variable → `--update-url`) and can be changed in Admin if needed. The release workflow attaches the three files to the GitHub
Release; if the repository is private, copy those three files to a public https location and set `UPDATE_MANIFEST_URL` to it.

### Keys (do this once; the owner types secrets, never pastes them in chat)
```
node apps/server/dist/installer/cli.js make-keys --out keys
```
* `keys\update-signing-PRIVATE.pem` → GitHub secret **`UPDATE_SIGNING_KEY`**. Keep a safe copy; **never commit it**.
* The matching public key is derived from the secret at build time and built into the installer – nothing to commit.
* If the private key is ever lost, installed PCs trust only that key: they need a new full installer once.

## Building and releasing
* Everything is scripted: `installer/build-windows.mjs` (stages the files, downloads and **checksum-verifies** the portable Node, compiles the two
  C# launchers, checks the bundled Node can load the Windows `better-sqlite3`, runs Inno Setup `installer/restrobill.iss`).
* **Release:** push a tag `v1.2.0` → workflow *Release (Windows installer)* builds and attaches `RestroBill-Setup.exe`, the update package and the signed manifest to a GitHub Release.
* **CI on every push** (*CI (Windows installer)*) builds two throw-away installers (1.0.0, 1.0.1) with a throw-away key and runs `installer/ci/test-installer.ps1`:
  silent install with port 3000 busy · service running + auto-start · HTTP 200 on `/admin` and `/admin/welcome` · secret created · firewall local-only ·
  shortcuts · Doctor report + window · backup · **upgrade 1.0.0 → 1.0.1 keeps data, secret and port** · **Update now** to 1.0.2 ·
  **tampered update refused** · **broken update rolled back** · uninstall keeps data · re-install finds the data · uninstall with *delete my data*.

## Code signing (removes the SmartScreen warning)
The build is ready for a certificate: add the secrets `CODE_SIGN_PFX_BASE64` (the `.pfx` as base64) and `CODE_SIGN_PASSWORD`; the release workflow then
signs `RestroBill.exe`, `RestroBillDoctor.exe`, the installer and the uninstaller with `signtool`. Without a certificate Windows shows
"Windows protected your PC" once – give the client `docs/SMARTSCREEN.md`.

## What is NOT covered by automatic tests
A real client PC, a real printer (cut, ₹, Bluetooth, USB), SmartScreen itself, antivirus products that quarantine new programs, a PC with no Edge/Chrome
(the shortcuts then open the default browser), a PC that is switched off during an update. Use `docs/FIRST_INSTALL_CHECKLIST.md` on the first real PC.

## Developers
`scripts/windows-setup.bat` (NSSM, builds on the PC) is **for developers only**. Never give it to a client.
