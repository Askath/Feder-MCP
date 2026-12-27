import { readFileSync, statSync } from 'node:fs';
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
    const db = statSync(join(folder, 'notes.sqlite'), {
      throwIfNoEntry: false,
    });
    if (db?.isFile()) {
      if (override === undefined) requireLocalProfile(folder);
      return folder;
    }
    if (db) break;
  }
  throw new Error(
    `No Feder notes.sqlite file found in ${folders.join(' or ')}. Open Feder and pass the folder shown by File → Open Database Folder after server.mts.`,
  );
}

// A running client can outlive a desktop switch. Recheck before every tool,
// including reads, and fail closed on unreadable or incomplete configuration.
export function requireLocalProfile(folder, env = process.env) {
  function profile(name) {
    try {
      return JSON.parse(readFileSync(join(folder, name), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return undefined;
      return null;
    }
  }
  const session = profile('cloud-session.json');
  const saved = profile('library-connection.json');
  const local =
    saved === undefined
      ? !env.FEDER_LIBRARY_URL
      : saved?.remote === false && typeof saved.url === 'string';
  if (local) {
    if (session === undefined) return;
    if (Number.isSafeInteger(session?.pid) && session.pid > 0) {
      try {
        process.kill(session.pid, 0);
      } catch (error) {
        if (error.code === 'ESRCH') return;
      }
    }
  }
  throw Error(
    'LOCAL_LIBRARY_REQUIRED: Feder MCP uses local SQLite. Switch Feder to Local or pass an explicit SQLite folder to the server.',
  );
}
