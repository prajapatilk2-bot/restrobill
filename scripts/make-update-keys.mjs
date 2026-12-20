#!/usr/bin/env node
/**
 * Makes the RestroBill UPDATE SIGNING KEY. Needs only Node.js - no install, no build.
 *
 *     node scripts/make-update-keys.mjs
 *
 * It writes two files into a new folder called  RestroBill-update-key  in your home folder:
 *   update-signing-PRIVATE.pem   SECRET. Goes into the GitHub secret UPDATE_SIGNING_KEY. Keep a safe copy.
 *   update-public.pem            Not secret. (The installer gets it automatically; this is just for your records.)
 *
 * It will NEVER replace a key that already exists: every installed RestroBill trusts the public half of THIS key,
 * so a new key would make all of them refuse every future update.
 * It does not print the secret and does not send anything anywhere.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const outDir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(os.homedir(), 'RestroBill-update-key');
const privFile = path.join(outDir, 'update-signing-PRIVATE.pem');
const pubFile = path.join(outDir, 'update-public.pem');

if (fs.existsSync(privFile) || fs.existsSync(pubFile)) {
  console.error(`\nSTOPPED. A key already exists in:\n  ${outDir}\n`);
  console.error('Nothing was changed. Do NOT make a second key: every installed RestroBill trusts the first one,');
  console.error('and a new key would make them all refuse updates. Use the key that is already there.\n');
  process.exit(1);
}

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

// Prove the pair works before saving anything: sign something, check it with the public half.
const probe = Buffer.from('restrobill key check');
const sig = crypto.sign(null, probe, crypto.createPrivateKey(privPem));
if (!crypto.verify(null, probe, crypto.createPublicKey(pubPem), sig)) {
  console.error('The new key did not pass its own check. Nothing was saved. Please try again.');
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(privFile, privPem, { mode: 0o600, flag: 'wx' });
fs.writeFileSync(pubFile, pubPem, { flag: 'wx' });

console.log(`
DONE. Your update signing key was made and checked.

  Folder:   ${outDir}
  SECRET:   update-signing-PRIVATE.pem   <- the one that matters. Never email it, never put it in GitHub files.
  Public:   update-public.pem

NEXT (see docs/OWNER_STEPS.md):
  1. Copy the whole text inside update-signing-PRIVATE.pem (open it with Notepad, Ctrl+A, Ctrl+C).
  2. GitHub -> your repository -> Settings -> Secrets and variables -> Actions -> New repository secret
     Name:  UPDATE_SIGNING_KEY      Value: paste it.
  3. Keep a safe copy of the file (for example on a USB stick kept at home). If it is lost you can never
     send an update to PCs that are already installed.
`);
