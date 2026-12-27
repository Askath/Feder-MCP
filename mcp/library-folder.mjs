import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function appDataPath(platform = process.platform, home = homedir(), env = process.env) {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support');
  if (platform === 'win32') return env.APPDATA || join(home, 'AppData', 'Roaming');
  return env.XDG_CONFIG_HOME || join(home, '.config');
}

export function resolveLibraryFolder(override, appData = appDataPath()) {
  // Match restoreLibraryFolder in the desktop app after the noteeditor rename.
  const folders =
    override === undefined ? [join(appData, 'Feder'), join(appData, 'noteeditor')] : [override];
  for (const folder of folders) {
    if (!folder) continue;
    const db = statSync(join(folder, 'notes.sqlite'), { throwIfNoEntry: false });
    if (db?.isFile()) return folder;
    if (db) break;
  }
  throw new Error(
    `No Feder notes.sqlite file found in ${folders.join(' or ')}. Open Feder and pass the folder shown by File → Open Database Folder after server.mts.`,
  );
}
