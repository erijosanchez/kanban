import { readdirSync, unlinkSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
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
 * Copies uploaded images that aren't in the backup folder yet (files never change, so
 * copying new names is enough). Returns how many were copied.
 */
export function backupUploads(uploadsDir, backupDir) {
  if (!uploadsDir || !existsSync(uploadsDir)) return 0;
  const target = join(backupDir, 'uploads');
  mkdirSync(target, { recursive: true });
  const have = new Set(readdirSync(target));
  let copied = 0;
  for (const f of readdirSync(uploadsDir)) {
    if (have.has(f)) continue;
    copyFileSync(join(uploadsDir, f), join(target, f));
    copied++;
  }
  return copied;
}

/**
 * Background jobs: expected-time alerts (working days, working hours) and the daily backup.
 * `tick` is exposed so tests can drive it with a fixed clock.
 */
export function createScheduler({
  service, db, log, timeZone, backup, uploadsDir = null, onExpiredSessions = () => {},
  alertHours = [8, 19], everyMs = 15 * 60_000, sessionsEveryMs = 60_000,
}) {
  /** Ends idle/expired sessions and closes their live connections. */
  function sweepSessions(at = Date.now()) {
    try {
      const ended = service.expireSessions(at);
      if (ended.length) onExpiredSessions(ended);
      return ended.length;
    } catch (e) { log?.error(e, 'session sweep failed'); return 0; }
  }

  function tick(at = new Date()) {
    const today = dateInZone(at, timeZone);
    const hour = hourInZone(at, timeZone);
    const result = { alerts: 0, backup: null, cleaned: 0, uploads: 0 };
    try { result.cleaned = service.cleanupAttachments(at.getTime()); } catch (e) { log?.error(e, 'attachment cleanup failed'); }
    // Each board skips its own non-working days inside runSlaCheck.
    if (hour >= alertHours[0] && hour < alertHours[1]) {
      try { result.alerts = service.runSlaCheck(at); } catch (e) { log?.error(e, 'sla check failed'); }
    }
    if (backup?.dir && hour >= backup.hour) {
      try { result.backup = backupNow(db, { dir: backup.dir, keep: backup.keep, date: today }); } catch (e) { log?.error(e, 'backup failed'); }
      if (result.backup) log?.info({ file: result.backup }, 'backup written');
    }
    if (backup?.dir) {
      try { result.uploads = backupUploads(uploadsDir, backup.dir); } catch (e) { log?.error(e, 'uploads backup failed'); }
    }
    return result;
  }
  let timer = null;
  let sessionsTimer = null;
  return {
    tick,
    sweepSessions,
    start() {
      setTimeout(() => tick(), 5_000).unref();
      timer = setInterval(() => tick(), everyMs);
      timer.unref();
      sessionsTimer = setInterval(() => sweepSessions(), sessionsEveryMs);
      sessionsTimer.unref();
    },
    stop() { clearInterval(timer); clearInterval(sessionsTimer); },
  };
}
