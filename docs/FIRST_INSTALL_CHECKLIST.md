# First install on a real client PC – checklist (10 lines)

Print this. Tick each line. Anything that does not match: stop and send the **RestroBill Doctor** report.

1. PC is Windows 10 or 11, 64-bit, with a free internet-or-LAN connection. Receipt printer switched on, paper in.
2. Copy `RestroBill-Setup.exe` to the PC (pen drive is fine). Double-click it. If a blue "Windows protected your PC" box appears: **More info → Run anyway** (see `SMARTSCREEN.md`).
3. Press **Yes** on the permission question, then **Install**. Wait about a minute. No command window should be needed.
4. The setup page opens by itself in a clean window: choose a **new PIN** (not 0000), type the restaurant name, press **Next** through the steps.
5. Printer step: open **Printer setup**, pick the printer, press **Test print**. Paper must come out with the test text and be cut. (Not tested by us on your hardware!)
6. Desktop must now show 4 icons: **Admin, POS (Cashier), Kitchen - Waiter link, RestroBill Doctor**. Double-click **POS** – it opens.
7. On a phone on the **same Wi-Fi**, scan the QR code from the last wizard step (or the **Kitchen - Waiter link** icon). Add the page to the Home screen. Place a test order; it must appear on the POS and print in the kitchen.
8. Double-click **RestroBill Doctor**. Every line must be green (yellow is fine for WhatsApp / Cloud if you do not use them). Press **Save report** and keep the file.
9. Restart the PC. Wait 2 minutes **without logging into anything**. Open the POS icon – it must open (the service starts by itself).
10. In **Admin → System**: press **Back up now**, then **Check for updates**. Copy `C:\ProgramData\RestroBill\backups` to a pen drive and hand the owner the Doctor report.
