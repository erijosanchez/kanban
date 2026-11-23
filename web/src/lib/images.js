/** Rules for images attached to comments (the server enforces the same ones). */
export const ACCEPTED = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_PER_COMMENT = 6;
// Big photos and screenshots are re-encoded in the browser so they upload and load fast.
const SHRINK_OVER_BYTES = 1.5 * 1024 * 1024;
const MAX_SIDE = 2560;

/** Picks the image files out of a paste/drop/file-input list. */
export function imageFiles(list) {
  return [...(list ?? [])].filter((f) => f && f.kind !== 'string' && ACCEPTED.includes(f.type));
}

/** Why a file can't be attached, or null if it can. */
export function rejectReason(file) {
  if (!ACCEPTED.includes(file.type)) return `${file.name || 'El archivo'} no es PNG, JPG, WEBP o GIF.`;
  if (file.size > MAX_BYTES * 4) return `${file.name || 'La imagen'} pesa demasiado (máx. 5 MB).`;
  return null;
}

/** "284 KB", "1.2 MB" */
export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Target size for a downscale that keeps the aspect ratio. */
export function fitWithin(width, height, maxSide = MAX_SIDE) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/**
 * Returns the file to upload: GIFs and small images as they are; large ones re-encoded as
 * WEBP (or JPEG) at most 2560 px wide. Throws if the result still exceeds 5 MB.
 */
export async function prepareImage(file) {
  let out = file;
  if (file.type !== 'image/gif' && typeof createImageBitmap === 'function') {
    let bitmap = null;
    try { bitmap = await createImageBitmap(file); } catch { /* unreadable: send as is, the server decides */ }
    if (bitmap && (file.size > SHRINK_OVER_BYTES || Math.max(bitmap.width, bitmap.height) > MAX_SIDE)) {
      const { width, height } = fitWithin(bitmap.width, bitmap.height);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/webp', 0.86))
        ?? await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.86));
      if (blob && blob.size < file.size) out = blob;
    }
    bitmap?.close?.();
  }
  if (out.size > MAX_BYTES) throw new Error(`${file.name || 'La imagen'} pesa más de 5 MB.`);
  return out;
}
