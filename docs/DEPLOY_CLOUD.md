# Put your restaurant on the cloud — step by step

For you, the owner. No computer knowledge needed. Do the steps **in order**. It takes about **1 hour**, the first time.

> **The golden rule:** you type every password and key **yourself**, only into the **Neon** and **Render** pages (and the RestroBill pages).
> **Never** send a key or password to anyone — not in chat, not by WhatsApp, not by email. Not even to the person who helps you.
> If a helper needs to see the Render page, add them as a team member in Render instead.

> **Screens change.** Neon and Render sometimes rename buttons. If a button has a slightly different name, pick the nearest one.
> Where I am not sure, I say so.

---

## What you will end up with

- **The cloud** (on Render + Neon) is the **main** place. Waiters, cashier and kitchen all open **one web address** on their phones.
- **The shop PC** keeps a **copy** and **prints** the tickets. If the internet or the cloud stops, the screens jump to the shop PC **by themselves**, and when the cloud is back they jump back. Nothing is lost.

## The 4 secrets — who makes them, what they do

| Name | What it is | Who makes it | If you lose it |
|---|---|---|---|
| **DATABASE_URL** | the address + password of your Neon database | **Neon** makes it, **you paste** it into Render | You can make a new one in Neon (step 2). Nothing is lost |
| **JWT_SECRET** ("login secret") | proves who is logged in | **Render makes it.** You never type it | Nothing. Everybody just logs in again |
| **PIN_PEPPER** ("PIN secret") | locks all staff PINs inside the database | **You make it** (step 1) | **Nobody can log in** until you do the "lost PIN secret" steps at the end. **Back it up!** |
| **SETUP_KEY** ("setup key") | needed **once**, for the very first login | **Render makes it.** You read it once, then **delete** it | Nothing. Render makes another (see the end) |

---

## Step 1 — Make your PIN secret, and back it up FIRST

The PIN secret is a **long sentence only you know**. At least **16 characters**.

**How to make a good one**
1. Pick **4 words that are not connected**, and 2 numbers. Not a song, not a family name, not your phone number.
   Example of the *shape*: `river-lamp-orange-tractor-48-17` (make your own, do not use this one).
2. Use small letters and dashes. No spaces. Easy to copy.

**How to back it up (do ALL of these, today, before going on)**
1. **Write it on paper**, twice. Put one paper at home and one in the shop safe or with a person you trust.
2. **Save it in your phone's password keeper** (for example *Google Password Manager* or *Bitwarden*). Name it `RestroBill PIN secret`.
3. **Test your backup:** close the note, open it again from the password keeper, and **read it back**. Check that it is exactly the same.
4. **Never** send it by WhatsApp, SMS or email, and never type it into a chat.

> You will type this secret **two times**: in Render (step 3) and on the shop PC (step 6).

---

## Step 2 — Neon: get the database address

You already have a Neon project (Singapore). Good.

1. Go to **console.neon.tech** and log in.
2. Click your **project** (the one in Singapore).
3. On the project page click the big **Connect** button.
4. In the box that opens:
   - **Branch:** leave `main`.
   - **Database / Role:** leave the default.
   - Find the switch called **Connection pooling** and **turn it OFF**. (We want the *direct* address. It is simpler and safer for RestroBill.)
5. Click **Show password**.
6. You will see a long line that starts with `postgresql://`. Click **Copy**.
7. **Keep this page open.** You will paste this line into Render in the next step. It is a **password** — treat it like one.

> The line may end with `?sslmode=require&channel_binding=require`. That is fine. RestroBill handles it.

---

## Step 3 — Render: start the cloud

> This step needs the version of RestroBill that has the new `render.yaml` on the `main` branch of your GitHub. If you are not sure, ask your helper to confirm it is merged. (They do not need any key for that.)

1. Go to **dashboard.render.com** and log in.
2. Click **New +** (top right) → **Blueprint**.
3. **Connect your GitHub.** Your RestroBill repository is private, so Render must be allowed to see it:
   - If you do not see `restrobill` in the list, click **Configure account** (or *Connect GitHub*), and on GitHub choose **Only select repositories → restrobill → Save**.
4. Click your **restrobill** repository → **Connect**.
5. **Branch:** `main`. Give the blueprint any name, like `restrobill`.
6. Render now shows the settings it needs **from you**. It will ask for two values:
   - **DATABASE_URL** → paste the long `postgresql://…` line from Neon (step 2).
   - **PIN_PEPPER** → type your PIN secret from step 1. **Type it carefully.** Check it twice.
7. Click **Apply** (or **Deploy Blueprint**).
8. **Wait.** The first build takes **5 to 10 minutes**. Look for the word **Live** (green).
9. On the service page, under the name, you will see your address, like `https://restrobill-xxxx.onrender.com`. **Write it down.** This is your **cloud address**.

> Render has already made **JWT_SECRET** and **SETUP_KEY** for you. You do not type them.

**If it does not become Live:** open the service → **Logs**. Look for a red line.
- `safe store could not be prepared` → the Neon address is wrong. See "If something goes wrong".
- `PIN_PEPPER` → the secret is missing or shorter than 16 characters.

---

## Step 4 — First login (the setup key)

1. Open your **cloud address** in the phone or computer. **The first time can take about a minute** (the free plan wakes up). Wait.
2. Add `/admin` at the end: `https://restrobill-xxxx.onrender.com/admin`
3. Click **Load Staff List**. Choose **Admin**.
4. A yellow box says **Setup key**. Get it:
   - Render → your service → left menu **Environment** → find **SETUP_KEY** → click the little **eye** icon → **copy** it.
5. Paste it in the **Setup key** box. Type the PIN **0000**. Click **Login**.
6. The **welcome wizard** opens:
   - **Step 1:** choose your **own PIN** (4 to 8 numbers). Remember it.
   - **Step 2:** the restaurant name and address.
   - **Step 3 (printer):** skip. The **shop PC** does the printing (step 6).
   - **Cloud step:** skip.
7. **Now delete the setup key** (so nobody else can ever use it):
   - Render → **Environment** → **SETUP_KEY** → click the **bin / delete** icon → **Save Changes**. Render restarts the service.

> If you ever need the setup key again, add a new variable called `SETUP_KEY` with a long made-up value, and Save.

---

## Step 5 — Fill the cloud with your restaurant

**Important:** the cloud starts **empty**. The shop PC will take a **copy of the cloud** (step 6). So set up the cloud first.

In **Admin** on the cloud address:
1. **Menu** → add your menu. You can use **Import CSV** (the same file you used on the PC).
2. **Tables** → add your tables.
3. **Staff** → add every waiter and cashier with their PIN.
4. **Settings** → restaurant name, GST number, UPI id.

> **Old bills:** the bills already on your shop PC are **not moved** to the cloud. They stay safe in the PC's backup file. Start the cloud on a **quiet day** (for example a closed day).

---

## Step 6 — Link the shop PC

You do the first part on the **cloud**, the second part on the **shop PC**.

**On the cloud (phone or computer):**
1. Open the cloud address → **/admin** → log in.
2. In the left menu click **Shop PC**.
3. Click **Make a pairing code**. A code like `K7QM-4XPD` appears. It works **once**, for **15 minutes**.

**On the shop PC:**
1. Open RestroBill **Admin** (double-click the **RestroBill Admin** icon) and log in.
2. In the left menu click **Shop PC**.
3. Fill in:
   - **Cloud address:** your `https://restrobill-xxxx.onrender.com`
   - **Pairing code:** the code from the cloud
   - **The secret:** your **PIN secret** (the same words as in step 1)
   - **Name of this PC:** `Counter PC`
4. Tick the box **"replace them with the cloud's copy"**. (A backup of the PC is saved first.)
5. Click **Pair this PC**.
6. After a minute you see a **green box**: *"This PC has a current copy of your restaurant"*.

**Printers:** keep the printers set up on the **shop PC** (Admin → Printers), exactly as before. The shop PC prints the cloud's tickets on them.
If you use **separate printers for drinks/food (stations)**, set the **same stations** on the cloud too (Admin → Printers), so each ticket knows where to go.

**WhatsApp:** stays on the shop PC (scan the QR there, as before).

---

## Step 7 — The emergency address

When the cloud does not answer for **15 seconds**, the staff screens jump to the **shop PC**. For this they need the PC's address on your shop Wi-Fi.

1. On the **cloud**: Admin → **Shop PC** → find **Emergency address**.
2. Next to *"The shop PC says it can be reached at"* you should see an address like `http://192.168.1.20:3000`. That is the PC's address. If it looks right, you are done. (If it is empty, wait one minute and look again.)
3. To use a different address, type it in the box and press **Save**.

**Make the address never change (ask your helper, 5 minutes, no keys needed):** in the shop's **router** settings, give the shop PC a **fixed address** ("DHCP reservation" or "address reservation"). Otherwise the PC's address can change after a power cut and the emergency jump will fail.

**Remember:**
- The emergency jump only works for phones **on the shop Wi-Fi** (not on mobile data).
- Staff must have **opened the cloud screen once** on their phone while the cloud was working.
- Staff phones should use the **cloud address** (the `https://…` one), not the PC address.

---

## Step 8 — The live test (do it on a quiet day, before opening)

Tick each box. Write down anything that is different.

### A. A normal order (cloud ON)
- [ ] On a staff phone open the cloud address → **/waiter**. Log in as a waiter. The corner light is **green "Cloud"**.
- [ ] Take an order for a table. Press **Send Order**.
- [ ] The **kitchen ticket prints** on the shop printer, **once**, within about 10–20 seconds.
- [ ] On the cashier screen (**/pos**) the order is there. Make the **bill** and take a **payment**. The bill prints.
- [ ] On **Admin → Dashboard** the sale is counted.

### B. Switch the cloud OFF on purpose
Keep the **waiter screen open** on the phone.
- [ ] Render → your service → **Settings** → scroll down → **Suspend Service** → confirm.
- [ ] Within about **15 seconds** the phone shows an amber bar *"The cloud is not answering"*, then the screen **moves by itself** and an orange bar says **EMERGENCY MODE – local server**.
- [ ] **Log in with your PIN** (the same PIN as always). Take an order and **Send Order**.
- [ ] The kitchen ticket prints. Its number starts with **L** (for example **KOT #L1**).
- [ ] On the cashier screen make a bill. Its number starts with **INV-L-**. Take the payment.

### C. Switch the cloud ON again
- [ ] Render → your service → **Resume Service**. The free plan needs **1 to 2 minutes** to wake up.
- [ ] On the phone the orange bar says *"Cloud is back. Handing over…"*, then *"Going back in …"*.
- [ ] After about a minute the screen **goes back to the cloud by itself** and a green bar says **"Back on cloud"**.
- [ ] On the cloud Admin → **Dashboard**: the emergency sale is there, **once**.
- [ ] Admin → **Conflicts**: nothing to settle (or only things you chose to change during the test).
- [ ] Admin → **Free or paid?**: it shows **1 time** the PC could not reach the cloud.

### D. The sleepy cloud (free plan)
- [ ] Leave the cloud alone for **20 minutes**, then open the cloud address on a phone. You should see **"Cloud is waking up… nothing is lost"** and it then opens by itself.

**If A, B and C all work, you are ready.** If any box fails, write down which one and what you saw, and send me **only that** (never a key).

---

## Keeping going

**Updating later:** Render → your service → **Manual Deploy** → **Deploy latest commit**. Do it **outside service hours**. (Nothing updates by itself.)

**Money and limits (prices change, so look at the pages):** Render and Neon free plans sleep and have limits. The shop PC keeps asking the cloud every few seconds, which keeps the database awake and uses its free hours faster. The page **Admin → Free or paid?** shows how often your cloud was out of reach and tells you when to pay. Look at **render.com/pricing** and **neon.tech/pricing**.

**Changing the database password:** Neon → your project → **Roles** → reset the password → copy the new address → Render → **Environment** → **DATABASE_URL** → paste → **Save Changes**.

---

## If something goes wrong

| What you see | What to do |
|---|---|
| The page is blank / spinning for a minute | The free plan is waking up. Wait 1–2 minutes |
| Render **Logs** say `safe store could not be prepared` | The Neon address is wrong or the Neon project is paused. Do step 2 again and paste it again in Render → Environment → **DATABASE_URL** |
| Login says *"The setup key is missing or wrong"* | Copy **SETUP_KEY** again from Render (eye icon). If you deleted it, add a new one (see step 4) |
| Logs say the stored PINs **"could not be read"** | The **PIN secret** is different from before. Use your backup (step 1). If it is truly lost, see below |
| The staff screens do not jump to the shop PC | Check Step 7. The shop PC must be **on**, paired (green box on its Shop PC page), and the phone must be on the **shop Wi-Fi** |
| The shop PC says *"The secret you typed does not match"* | Type the PIN secret again, carefully. Ask for a **new pairing code** |
| A ticket says **CHECK THIS ONE** | The shop PC could not be sure it printed. Look at the printer. Press **Print again** only if the ticket is missing |

### If the PIN secret is lost for good

Your **data is safe** (menu, bills, tables). Only the **PINs** are lost. You can start the PINs again:

1. Make a **new PIN secret** (step 1) and back it up **properly this time**.
2. Render → **Environment**:
   - change **PIN_PEPPER** to the **new** secret,
   - add a variable **RESET_STAFF_PINS** with the value `yes`,
   - add a variable **SETUP_KEY** with a long made-up value (you will need it once).
3. **Save Changes.** The cloud restarts.
4. Log in as **Admin** with the PIN **0000** and the **SETUP_KEY** you just made. Choose a new Admin PIN.
5. Give **every waiter and cashier a new PIN** (Admin → Staff).
6. Delete **SETUP_KEY** again. (You can leave `RESET_STAFF_PINS` — it does nothing once the secret is right. It is cleaner to delete it.)
7. **On the shop PC:** Admin → Shop PC → **Remove the pairing**, then pair again (step 6) with the **new** secret.

---

## Checklist for the owner (keep this)

- [ ] PIN secret written on paper (2 copies) **and** saved in the phone password keeper — and read back once.
- [ ] `DATABASE_URL` and `PIN_PEPPER` typed only in Render. Never sent to anyone.
- [ ] `SETUP_KEY` deleted in Render after the first login.
- [ ] Shop PC paired (green box). Emergency address looks right. Shop PC has a fixed address in the router.
- [ ] Live test A, B and C done and written down.
