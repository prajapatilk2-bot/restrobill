# Owner steps: your first release (simple language)

You do these **once**, on **your own computer** (never a client PC). It takes about 30 minutes. Nobody else ever needs your secret key,
and you never paste a key or password into a chat with anybody (including Claude).

## The idea in four lines

- Your **source code stays private** in your private GitHub repository.
- The **finished installer** goes to a **second, public, empty** repository called `restrobill-downloads`. It holds only the installer and update files, no code.
- Client PCs download from that public link, with **no GitHub login**.
- Every update is **signed with your secret key**. A PC only installs an update that carries your signature, so a public link is safe.

---

## Step 1. Make your update signing key (once, ever)

1. Install Node.js from nodejs.org (the "LTS" button). Click Next, Next, Finish.
2. On GitHub, open your private repository, then the folder `scripts`, then the file `make-update-keys.mjs`. Click the **Download raw file** button (the little arrow). Save it to your Desktop.
3. Open **Command Prompt** (press the Windows key, type `cmd`, press Enter) and type:

   ```
   node Desktop\make-update-keys.mjs
   ```
4. It says **DONE** and makes a folder `RestroBill-update-key` in your user folder. Inside it:
   - `update-signing-PRIVATE.pem` is **the secret**. 
   - `update-public.pem` is not secret.
5. **Make a safe copy** of the PRIVATE file (a USB stick kept at home). **If you lose it you can never send an update to PCs that are already installed.**

If you run the command again it refuses and changes nothing. That is on purpose: a second key would make every installed PC refuse updates.

## Step 2. Give the secret key to GitHub

1. Open `update-signing-PRIVATE.pem` in Notepad. Press Ctrl+A, then Ctrl+C.
2. GitHub, your private repository, **Settings**, **Secrets and variables**, **Actions**, **New repository secret**.
3. Name: `UPDATE_SIGNING_KEY`. Value: paste. Click **Add secret**.

## Step 3. Make the public downloads repository

1. GitHub, **New repository**. Name: `restrobill-downloads`.
2. Choose **Public**. Tick **Add a README file**. Click **Create repository**.
3. Put **nothing else** in it. (It must never contain your code.)

## Step 4. Let the build publish there (a limited token)

1. GitHub, your picture (top right), **Settings**, **Developer settings**, **Personal access tokens**, **Fine-grained tokens**, **Generate new token**.
2. Name: `restrobill-publish`. Expiration: 1 year. (Put a reminder in your phone calendar. When it expires, make a new one and replace the secret in step 5.)
3. **Repository access**: *Only select repositories*, then choose **restrobill-downloads** only.
4. **Permissions**, **Repository permissions**, **Contents**: **Read and write**. Leave the rest as it is.
5. Click **Generate token** and copy it.

## Step 5. Tell the build where to publish

In your **private** repository, **Settings**, **Secrets and variables**, **Actions**:

- **Secrets** tab, **New repository secret**: Name `DOWNLOADS_REPO_TOKEN`, Value: the token from step 4.
- **Variables** tab, **New repository variable**: Name `DOWNLOADS_REPO`, Value: `your-github-name/restrobill-downloads`.

Do this **before** the first build. The "where to look for updates" address is built into the installer, so it must already be set.

## Step 6. Build the first release

1. Your private repository, **Actions**, **Release (Windows installer)**, **Run workflow**.
2. Version: `1.0.0`. Click **Run workflow**. Wait about 15 minutes for the green tick.
   - If it goes red, it says why in plain words in the log, for example "DOWNLOADS_REPO is PRIVATE" or "UPDATE_SIGNING_KEY is not set".

## Step 7. Your link for clients

```
https://github.com/your-github-name/restrobill-downloads/releases/latest/download/RestroBill-Setup.exe
```

Check it works: open that link in a **private / incognito window**. The download must start without asking you to log in. Send this link to the client, or copy the file to a USB stick.

On the client PC they only double-click, press Next, Install. (If Windows shows a blue "protected your PC" screen, see `docs/SMARTSCREEN.md`: More info, Run anyway.)

## Later: sending an update

1. Run **Release (Windows installer)** again with the next number, for example `1.0.1`.
2. On each PC, **Admin, System**, shows "Update available". The owner presses **Update now**. It backs up first, installs, and goes back by itself if the new version does not start.

## Things to remember

- **Never** put the PRIVATE key, the token or any password in a file in the repository, an email or a chat.
- The downloads repository is public, so anyone who knows the link can download the installer. It contains no secrets and no client data. Updates still work only with your signature.
- Not yet proven: this release path has never been run for real (it needs your key and token). The first run is the real test, so do it before any client visit.
