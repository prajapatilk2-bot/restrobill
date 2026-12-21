# Putting RestroBill's cloud copy online (free plan)

> **This guide is for the OLD "owner view" copy and is replaced.** RestroBill now runs as the real cloud (the main place),
> on Render + Neon. Use **[docs/DEPLOY_CLOUD.md](DEPLOY_CLOUD.md)** instead. The rest of this page is kept only for people who
> already run the old owner-view copy (`apps/cloud`).

This guide is for a non-technical owner. You do **not** need to install anything on a server.
It takes about 30–40 minutes the first time.

**What you get:** a private web page where you (the owner) can see today's sales, bills and payments
from your phone, plus a safe copy of your data. Your restaurant keeps working exactly as before: orders,
KOT and bills are still made on the billing PC. If the internet or the cloud is down, nothing changes in
the restaurant. The PC sends the data later, by itself.

**What it costs:** nothing, on the free plans of two services:

| Service | What it does | Why it is free-plan friendly |
|---|---|---|
| **Neon** | keeps the database (your data) | free plan, no card needed at sign-up (check their page) |
| **Render** | runs the owner web page | free plan, gives you a free `https://….onrender.com` address — no domain to buy |

> **Passwords and keys:** type them only into the Neon / Render / RestroBill pages yourself.
> Never send them to anyone in chat or email — not to Claude, not to a helper. If a helper needs access,
> add them as a team member in Render instead.

## What to expect from a free plan (important)

- **The first page load can take about a minute.** Render's free web service goes to sleep when nobody
  uses it. The billing PC wakes it up when it sends data, and it waits patiently. This does not affect billing.
- **A free plan is not a backup.** Free services can be paused, limited or removed. That is why your
  billing PC downloads an encrypted copy of the cloud data **every day** and keeps the last 14 (Step 8).
  Keep a copy of those files on a pen drive now and then.
- **Free limits change.** Look at the Neon and Render pricing pages before you start. RestroBill is built
  to stay small: the PC sends data in batches every 10 minutes (not constantly), nothing is written to
  Render's disk, and the page does not keep asking the database for updates.
- The owner page always shows **"Last updated …"** and turns yellow/red if the PC has not reported for a
  while, so old numbers are never shown as if they were live.

---

## Step 1 – Make sure the code is on GitHub

The RestroBill code is already in your GitHub repository (`prajapatilk2-bot/restrobill`).
The cloud part needs the branch that contains the cloud files (the pull request named *Cloud sync*).
If that has not been merged yet, you will pick that branch in Step 4.

## Step 2 – Create the database on Neon

1. Go to **neon.com** and press **Sign up** (you can use your Google or GitHub login).
2. Create a **project**. Name it `restrobill`. Choose the region **closest to you**
   (for India: *Asia Pacific (Singapore)*). Keep the default database name.
3. On the project page press **Connect**. You will see a long address that starts with
   `postgresql://`. Switch **"Show password"** on and press **Copy**.
   Keep this tab open — you paste it into Render in Step 4. **Treat it like a password.**

## Step 3 – Sign up on Render

1. Go to **render.com** → **Get started** → sign up with GitHub.
2. When Render asks, allow it to read your `restrobill` repository.
   (You can allow only that one repository.)

## Step 4 – Create the cloud service

1. In Render press **New +** → **Blueprint**.
2. Pick the `restrobill` repository and the branch that has the cloud files.
   Render finds the file `render.yaml` and shows one service called **restrobill-cloud** on the **Free** plan.
3. Render asks for **DATABASE_URL**. Paste the Neon address you copied in Step 2. Press **Apply**.
4. Wait while Render builds (3–6 minutes). When the status says **Live** your address appears at the
   top of the page, like `https://restrobill-cloud-abcd.onrender.com`. Write it down.
5. Open `https://your-address/healthz`. You should see `{"ok":true}`.

If the build says **Failed**, open the **Logs** tab, copy the last 20 lines and show them to your
developer. Do not include the DATABASE_URL.

## Step 5 – Create your owner login (once)

1. In Render open your service → **Environment**. Find **SETUP_KEY** and press the eye icon to show it.
   Select it and copy it (Render made this long random value for you).
2. Open your cloud address in the browser. Press **Set up a new restaurant**.
3. Fill in: the **setup key** you just copied, your **restaurant name**, an **owner username**, and a
   **long owner password** (10+ characters). Press **Create**, then log in.
4. **Switch setup off:** back in Render → Environment, **delete the SETUP_KEY line** and save.
   (This stops anyone from creating more restaurants on your server.)
   Write your owner password on paper and keep it safe. If you forget it, your developer can reset it in the database.

## Step 6 – Link the billing PC

1. On the cloud page open **Billing PCs** → **Make a pairing code**. A code like `AB3DE-FG7HJ` appears.
   It works **once** and for **15 minutes**.
2. On the billing PC open RestroBill → **Admin → ☁️ Cloud Sync**.
3. Type your cloud address (the `https://…onrender.com` one) and the pairing code → **Link this PC**.
   The first time may take a minute (the cloud is waking up).
4. The screen now shows **Linked to** your restaurant name. All your existing menu, orders, bills and
   payments are uploaded automatically (this is called *backfill*). Passwords/PINs and WhatsApp login
   files are never uploaded.

You can see on that screen at any time: whether the cloud is reachable, **how many records are waiting**,
**when the last successful send was**, and any problems. **Send now** forces a send.

## Step 7 – Look at your numbers

Open your cloud address on any phone → log in. **Today** shows sales, payments by method and the latest
bills, with a *Last updated* line. Voided bills are shown separately, never counted as sales.

You can also change **menu names, prices and availability** from the cloud page (**Menu & prices**).
The billing PC picks the change up at its next check-in. Rules:

- Old bills and old orders are **never** changed — they keep the price they were made with.
- If someone changed the same item on the PC first, **the PC version wins** and the cloud change is
  shown as "rejected" with the reason.
- Tax rates, GSTIN, UPI and printer settings can only be changed on the PC.
- Menu items are never deleted, only hidden (archived).

## Step 8 – Turn on the daily backup (do this the same day)

On the billing PC: **Admin → Cloud Sync → Daily backup**. Choose a **backup password** (8+ characters),
write it on paper, and press **Save**, then **Back up now**.

- The PC saves an encrypted file in its `data\cloud-backups` folder, once a day, and keeps the last 14.
- Without the backup password the files cannot be opened. Keep the paper safe, and copy the files to a
  pen drive once a week.

## If something goes wrong

| What you see | What it means / what to do |
|---|---|
| Cloud Sync says **Cloud not reachable** | Normal if the internet is down or the free cloud is waking up. Billing is not affected. The PC retries by itself and sends everything when it is back. |
| **Waiting to be sent** number is big and not going down | Press **Send now**. If the problem text stays, check the Render page shows **Live**. |
| Cloud Sync says **Link removed** | The cloud no longer accepts this PC (someone pressed Remove, or the database was restored). Make a new pairing code (Step 6) and link again. Nothing is lost; everything is sent again. |
| **Records the cloud refused** list | A bill/payment copy that differs from what the cloud already holds. They stay safe on the PC. Show the list to your developer. |
| Owner page says data is old (red) | The PC has not reported for a long time. Check the PC is on and Cloud Sync is linked. |
| Forgot owner password | Ask your developer (needs database access). |
| Lost the cloud database | See "Restoring from a backup" below. |

## Restoring from a backup (developer or helper, about 10 minutes)

Use this if the Neon database is lost or you move to a new one.

1. Create a **new, empty** Neon database (Step 2) and put its address in Render as `DATABASE_URL`.
2. On a computer with the RestroBill code and Node installed, in the `restrobill` folder:

   ```bash
   pnpm install
   pnpm --filter @restrobill/shared build
   pnpm --filter @restrobill/cloud build
   ```

3. Run the restore. Type the three values yourself into your own terminal (they are not logged):

   ```bash
   cd apps/cloud
   export DATABASE_URL='paste the NEW empty database address here'
   export BACKUP_PASSPHRASE='the backup password from your paper'
   export OWNER_USERNAME='owner' OWNER_PASSWORD='a new long password'
   node dist/cli/restore.js "path/to/cloud-backup-….rbcb"
   ```

   It refuses to run if the database is not empty, and if the password is wrong or the file is damaged.
4. In Render the service restarts and you can log in with the new owner login.
5. Billing PCs must be **linked again** (Step 6) because device credentials are never stored in a backup.

## Security checklist

- [ ] Change the default admin PIN `0000` on the billing PC (Admin → Staff).
- [ ] Set a strong `JWT_SECRET` in the PC's `.env` (the Windows setup script creates one; never use the sample value).
- [ ] Delete **SETUP_KEY** in Render after Step 5.
- [ ] Use a long unique owner password; the account locks for 15 minutes after 5 wrong tries.
- [ ] Press **Remove** on the *Billing PCs* page for any PC you no longer use or that was stolen — it stops
      working immediately.
- [ ] Never put the Neon address, the owner password or the backup password in a chat, email or screenshot.
