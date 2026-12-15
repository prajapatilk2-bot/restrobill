# Printers – how RestroBill prints

RestroBill can print kitchen tickets (KOT) and customer bills on almost any printer.
Everything is set up in **Admin → Printers** (plain words, no technical fields). In the app, **Printer help** has the same
steps in English with Hindi lines.

## What the owner can choose

| Choice | For which printer | Notes |
|---|---|---|
| **Network cable or Wi-Fi printer** | Receipt printers with an IP address | IP + port (9100). **Find my printer** searches the network. |
| **Printer installed on this Windows PC (USB cable)** | Any receipt printer that Windows knows | Pick from a list. No sharing, no share names. Raw ESC/POS goes through the Windows print spooler. |
| **Bluetooth or serial (COM port)** | Bluetooth / serial receipt printers | Pair in Windows first; pick the COM port and speed. |
| **Any printer – print from the browser** | A4, laser, inkjet, or a printer with only a Windows driver | A clean page (58 mm, 80 mm or A4) and the normal print window. Can print by itself from the POS / Kitchen screen. |
| **No printer – Kitchen screen** | Kitchen only | Tickets show on `/kitchen` with a **Ready** button. |

* **Two printers:** "Kitchen (KOT)" and "Bill (customer receipt)", each with its own connection and paper width.
  Tick **Use the same printer for both** to use one.
* **Kitchen stations (optional):** send some menu categories (for example Drinks) to another printer. One order is split into one ticket per printer with the same KOT number.
* **Test print** on every printer: answers **Printed** or **Not printed, because …** in plain words, and prints a line-width check, the ₹ lines and a paper cut. You can test before you save.
* **Rupee sign:** by default it prints as `Rs.` (works on every printer). Untick that to send ₹. If ₹ comes out wrong, use **Text as picture** – the whole ticket is sent as a picture, so ₹ is always right. (Picture style prints English text and ₹; for Hindi item names use browser printing.)

## Never lose a ticket

Every KOT and bill is saved in the **Print Queue** first. If a printer fails the ticket stays there and is retried (every 30 seconds) until it prints.
The POS screen shows a red bar **"Kitchen printer not working"** with the reason and **Print this KOT in the browser instead**.
If the owner changes the printer, waiting tickets go to the new one.

## For the helper who installs it

* `scripts\printer-check.bat` – double-click on the client's PC. Lists the printers and COM ports, can send a test page to a Windows printer, a COM port or an IP address, and saves `printer-check-result.txt` on the Desktop (plain words).
* **Skip the print window** (browser printing): start Chrome with `--kiosk-printing` and set the receipt printer as the Windows default printer.
* Old settings (printer type / IP / USB name) are converted automatically the first time. The old Windows `copy /b` method is gone; a Windows printer name or `\\computer\share` is now sent through the spooler (RAW).
* Environment variables: `PRINT_RETRY_MS` (retry time, default 30000). `RESTROBILL_PRINTER_SIMULATE=1` pretends to be a Windows PC with two printers and two COM ports – **only for automated tests**.

## What has been tested, and what has not

| Part | Status |
|---|---|
| Network printer, Find my printer, test print, 58/80 mm width, paper cut, Rs./₹, text-as-picture (against a fake printer on port 9100) | Tested in the browser tests (CI) |
| Two printers (kitchen + bill), kitchen stations | Tested in the browser tests |
| Browser printing: KOT 80 mm page, bill A4 page, automatic printing, test page | Tested – the **page** that is printed; the browser's real print dialog and a real laser/inkjet printer are not part of the tests |
| Kitchen screen with Ready, cancelled-item card | Tested |
| Printer off → red bar → prints by itself when back; "print in the browser instead" | Tested |
| Windows and COM drop-downs, test result, saving | Tested with a **simulated** Windows PC (screens only) |
| **Windows print spooler (RAW) on a real Windows PC** | **NOT TESTED** – scripts parse and the C# compiles; run `scripts\printer-check.bat` on the client's PC |
| **Bluetooth / USB-serial printers on a real PC** | **NOT TESTED** – same |
| A real thermal printer's paper cut, ₹ look, picture quality | **NOT TESTED** – checked only that the right bytes are sent |
