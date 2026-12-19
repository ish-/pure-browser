import fs from 'fs';

/**
 * Replace a file's contents so that the next reader, the next launch included, finds either the
 * old contents or the new ones, never a cut. fs.writeFileSync truncates the file before writing:
 * a process that dies in between (SIGKILL, a second Ctrl+C, a crash) leaves it empty, and an empty
 * session.json cost every tab at the next start ("Unexpected end of JSON input"). Here the data
 * goes to `<file>.tmp` beside it, and rename(2) swaps it in. One process per profile
 * (requestSingleInstanceLock), and the write is synchronous, so the fixed temp name is never
 * shared.
 *
 * No fsync: that survives a killed process, not a kernel panic or power loss before the OS has
 * written the data. `{ flush: true }` would cover that too at ~5 ms of the main thread per save
 * (60 KB here, against 0.3 ms without), and the session is saved on every tab change.
 */
export function writeFileAtomic(file: string, data: string): void {
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // The write's own error is the one to report
    }
    throw err;
  }
}
