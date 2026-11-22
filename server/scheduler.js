import { readdirSync, unlinkSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { dateInZone, hourInZone } from '../shared/sla.js';

const BACKUP_RE = /^pista-(\d{4}-\d{2}-\d{2})\.db$/;

/**
 * Copies the live database into `dir/pista-<date>.db` (consistent snapshot via VACUUM INTO)
 * and keeps only the newest `keep` copies. Returns the file path, or null if today's exists.
 */
export function backupNow(db, { dir, keep = 30, date }) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `pista-${date}.db`);
  if (existsSync(file)) return null;
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const all = readdirSync(dir).filter((f) => BACKUP_RE.test(f)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) unlinkSync(join(dir, old));
  return file;
}

/**
 * Background jobs: expected-time alerts (working days, working hours) and the daily backup.
 * `tick` is exposed so tests can drive it with a fixed clock.
 */
export function createScheduler({ service, db, log, timeZone, backup, alertHours = [8, 19], everyMs = 15 * 60_000 }) {
  function tick(at = new Date()) {
    const today = dateInZone(at, timeZone);
    const hour = hourInZone(at, timeZone);
    const result = { alerts: 0, backup: null };
    // Each board skips its own non-working days inside runSlaCheck.
    if (hour >= alertHours[0] && hour < alertHours[1]) {
      try { result.alerts = service.runSlaCheck(at); } catch (e) { log?.error(e, 'sla check failed'); }
    }
    if (backup?.dir && hour >= backup.hour) {
      try { result.backup = backupNow(db, { dir: backup.dir, keep: backup.keep, date: today }); } catch (e) { log?.error(e, 'backup failed'); }
      if (result.backup) log?.info({ file: result.backup }, 'backup written');
    }
    return result;
  }
  let timer = null;
  return {
    tick,
    start() {
      setTimeout(() => tick(), 5_000).unref();
      timer = setInterval(() => tick(), everyMs);
      timer.unref();
    },
    stop() { clearInterval(timer); },
  };
}
