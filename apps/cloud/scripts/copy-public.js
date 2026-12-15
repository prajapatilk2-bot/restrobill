// Copies the owner web page next to the compiled code (cross-platform, no deps).
const fs = require('fs');
const path = require('path');
const from = path.join(__dirname, '..', 'src', 'public');
const to = path.join(__dirname, '..', 'dist', 'public');
fs.rmSync(to, { recursive: true, force: true });
fs.cpSync(from, to, { recursive: true });
