import { mkdirSync, writeFileSync, unlinkSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const KEY_RE = /^[0-9a-f]{32}\.(png|jpg|gif|webp)$/;

/**
 * Detects the real image type from the first bytes (never trust the extension or header).
 * SVG is deliberately not accepted: it can carry scripts.
 */
export function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Uploaded files on disk, named by a random key so names never collide or leak. */
export function createFileStore(dir) {
  mkdirSync(dir, { recursive: true });
  return {
    dir,
    save(buf, mime) {
      const key = `${randomBytes(16).toString('hex')}.${EXT[mime]}`;
      writeFileSync(join(dir, key), buf, { flag: 'wx' });
      return key;
    },
    path: (key) => join(dir, key),
    remove(key) {
      try { unlinkSync(join(dir, key)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    },
    /** Stored files with their modification time (only names this store created). */
    list() {
      return readdirSync(dir).filter((f) => KEY_RE.test(f)).map((f) => ({ key: f, mtimeMs: statSync(join(dir, f)).mtimeMs }));
    },
  };
}
