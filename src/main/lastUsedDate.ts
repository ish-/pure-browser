/**
 * When macOS last opened a file: the extended attribute `com.apple.lastuseddate#PS`, which
 * LaunchServices writes when a file is opened (from Finder, the Dock, `open`, shell.openPath),
 * 16 bytes: seconds and nanoseconds since the epoch, each a little-endian int64. downloads.ts asks
 * it whether a download has been opened.
 *
 * Read with /usr/bin/xattr (a native binary: about 20 ms for 40 files, measured), as Node has no
 * xattr API. Not `mdls -name kMDItemLastUsedDate`: on 40 files in ~/Downloads it had a date for 2
 * of the 5 that had the attribute (measured). Not the access time either: something reads every
 * downloaded file soon after it lands. Nothing elsewhere than macOS.
 */
import { execFile } from 'child_process';

export const LAST_USED_XATTR = 'com.apple.lastuseddate#PS';

/** Paths per xattr call, well under the argument limit. */
const CHUNK = 100;

/** The time in ms that the attribute's bytes (as xattr -px prints them) hold, or undefined. */
export function decodeLastUsed(hex: string): number | undefined {
  const bytes = hex.trim().split(/\s+/).map((h) => parseInt(h, 16));
  if (bytes.length < 16 || bytes.some((b) => !(b >= 0 && b <= 255))) return undefined;
  const int64 = (at: number) => bytes.slice(at, at + 8).reduceRight((n, b) => n * 256 + b, 0);
  const seconds = int64(0);
  const nanos = int64(8);
  return seconds > 0 ? seconds * 1000 + Math.floor(nanos / 1e6) : undefined;
}

/**
 * What `xattr -px LAST_USED_XATTR ...paths` printed, by path: one path prints its value alone,
 * several print `path: ` on a line, the value on the next, for each path that has it.
 */
export function parseLastUsedDates(stdout: string, paths: string[]): Map<string, number> {
  const dates = new Map<string, number>();
  if (paths.length === 1) {
    const time = decodeLastUsed(stdout);
    if (time !== undefined) dates.set(paths[0], time);
    return dates;
  }
  const wanted = new Set(paths);
  const lines = stdout.split('\n');
  for (let i = 0; i < lines.length - 1; i++) {
    const m = /^(.*): ?$/.exec(lines[i]);
    if (!m || !wanted.has(m[1])) continue;
    const time = decodeLastUsed(lines[i + 1]);
    if (time !== undefined) dates.set(m[1], time);
    i++;
  }
  return dates;
}

/** When macOS last opened each of `paths`, for those it has opened; empty elsewhere than macOS. */
export async function lastUsedDates(paths: string[]): Promise<Map<string, number>> {
  const dates = new Map<string, number>();
  if (process.platform !== 'darwin') return dates;
  // A line break in a name would make the output ambiguous
  const usable = paths.filter((p) => !p.includes('\n'));
  for (let i = 0; i < usable.length; i += CHUNK) {
    const chunk = usable.slice(i, i + CHUNK);
    // Exit status 1 when some file has no such attribute: what it printed still counts
    const stdout = await new Promise<string>((resolve) => {
      execFile('/usr/bin/xattr', ['-px', LAST_USED_XATTR, ...chunk], { maxBuffer: 1 << 20 }, (_err, out) => resolve(String(out ?? '')));
    });
    for (const [p, time] of parseLastUsedDates(stdout, chunk)) dates.set(p, time);
  }
  return dates;
}
