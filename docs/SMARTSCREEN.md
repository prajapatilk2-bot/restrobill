# If Windows says "Windows protected your PC"

**For the owner. One page. Nothing is wrong with the file.**

When you double-click `RestroBill-Setup.exe` for the first time, Windows may show a blue box:

> **Windows protected your PC**
> Microsoft Defender SmartScreen prevented an unrecognized app from starting.

This is normal for a new program that is not yet "signed" with a paid certificate. It does not mean a virus.

1. Click **More info** (small blue words, under the message).
2. A new button **Run anyway** appears. Click it.
3. Windows asks "Do you want to allow this app to make changes?" → click **Yes**.
4. Press **Install**. Wait about a minute. Done.

Good to know
* You only see the blue box once per PC. The program, once installed, does not show it again.
* Check the file came from you or your supplier. If the file came from an e-mail you did not expect, do not run it.
* If you see "This app can't run on your PC": the PC is 32-bit or older than Windows 10. RestroBill needs 64-bit Windows 10 or 11.
* The box disappears completely once the supplier adds a **code-signing certificate** (a yearly fee to a certificate company). The installer is already prepared for it; see `docs/INSTALLER.md`.
