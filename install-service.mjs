import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

// Consume a fixed upstream snapshot. Never run install hooks from the desktop repo.
const revision = '8debaa7b14185115dbc8a456dd72c49c7fb6a953';
process.chdir(import.meta.dirname);
if (existsSync('service') && !existsSync('service/.feder-generated')) {
  throw Error('Move the existing service directory aside before installing.');
}
const folder = mkdtempSync('.fetch-');
function git(...args) {
  execFileSync('git', args, { cwd: folder, stdio: 'inherit' });
}
try {
  git('init', '--quiet');
  git('fetch', '--depth=1', 'https://github.com/Askath/Feder.git', revision);
  git(
    'restore',
    '--source',
    revision,
    '--',
    'electron/storage',
    'shared/desktop-api.ts',
    'shared/save-note.ts',
  );
  writeFileSync(join(folder, '.feder-generated'), revision);
  rmSync('service', { recursive: true, force: true });
  rmSync(join(folder, '.git'), { recursive: true, force: true });
  renameSync(folder, 'service');
} finally {
  rmSync(folder, { recursive: true, force: true });
}
