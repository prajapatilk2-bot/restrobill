// Makes three signed (or deliberately damaged) update packages from a staged app, for the CI update tests.
//   good      version 1.0.2, a normal update
//   bad       version 1.0.3, signed correctly but the new server crashes at start  → must ROLL BACK
//   tampered  the good manifest with a changed word, old signature                  → must be REFUSED
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
const arg = (k) => process.argv[process.argv.indexOf(`--${k}`) + 1];
const stage = path.resolve(arg('stage')); const key = path.resolve(arg('key')); const out = path.resolve(arg('out'));
const cli = path.resolve('apps/server/dist/installer/cli.js');
fs.rmSync(out, { recursive: true, force: true });

function make(name, version, mutate) {
  const tmp = path.join(out, `_${name}`);
  fs.cpSync(path.join(stage, 'app'), tmp, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'version.json'), JSON.stringify({ version }));
  mutate?.(tmp);
  execFileSync(process.execPath, [cli, 'pack', '--app-dir', tmp, '--out', path.join(out, name), '--version', version, '--signing-key', key, '--notes', `CI ${name} update`], { stdio: 'inherit' });
  fs.rmSync(tmp, { recursive: true, force: true });
}
make('good', '1.0.2');
make('bad', '1.0.3', (d) => fs.writeFileSync(path.join(d, 'apps', 'server', 'dist', 'main.js'), 'console.error("broken on purpose"); process.exit(3);\n'));
fs.cpSync(path.join(out, 'good'), path.join(out, 'tampered'), { recursive: true });
const mf = path.join(out, 'tampered', 'manifest.json');
fs.writeFileSync(mf, fs.readFileSync(mf, 'utf8').replace('CI good update', 'CI EVIL update'));
console.log('test updates ready in', out);
