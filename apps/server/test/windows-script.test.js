// The PowerShell files the owner runs on the client's PC must contain exactly the code the server uses.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { RAWPRINT_CSHARP } = require('../dist/modules/printing/windows-scripts');

test('scripts/printer-check.ps1 uses the same raw-print code as the server', () => {
  const ps1 = fs.readFileSync(path.resolve(__dirname, '../../../scripts/printer-check.ps1'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(ps1.includes(RAWPRINT_CSHARP), 'C# raw-print block differs from apps/server/src/modules/printing/windows-scripts.ts');
});

test('printer-check.bat starts the PowerShell script', () => {
  const bat = fs.readFileSync(path.resolve(__dirname, '../../../scripts/printer-check.bat'), 'utf8');
  assert.match(bat, /printer-check\.ps1/);
});
