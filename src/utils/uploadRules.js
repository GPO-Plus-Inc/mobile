// Upload rules from contract v1.2: photos and signatures.
export const MAX_PHOTO_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_SIGNATURE_BYTES = 1024 * 1024; // 1 MB
export const PHOTO_CONTENT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/heic",
  "image/webp",
];
export const SIGNATURE_CONTENT_TYPE = "image/png";
export const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];

export function isPngBytes(bytes) {
  if (!bytes || bytes.length < PNG_MAGIC.length) return false;
  return PNG_MAGIC.every((b, i) => bytes[i] === b);
}

// "image/heif" and "image/jpg" style variants from pickers map onto the spec values.
export function normalizePhotoType(type) {
  const t = String(type || "").toLowerCase().split(";")[0].trim();
  if (t === "image/jpg" || t === "") return "image/jpeg";
  if (t === "image/heif" || t === "image/heic-sequence") return "image/heic";
  return t;
}

// Returns an error string, or null when the photo may be uploaded.
export function validatePhoto({ size, contentType }) {
  const type = normalizePhotoType(contentType);
  if (!PHOTO_CONTENT_TYPES.includes(type))
    return `Photos must be JPEG, PNG, HEIC or WebP (got ${type})`;
  if (!(size > 0)) return "The photo is empty";
  if (size > MAX_PHOTO_BYTES) return "The photo is over the 15 MB limit";
  return null;
}

// Returns an error string, or null. `bytes` is optional (checked when present).
export function validateSignature({ size, bytes, contentType }) {
  if (contentType && contentType !== SIGNATURE_CONTENT_TYPE)
    return "The signature must be a PNG";
  if (bytes && !isPngBytes(bytes)) return "The signature must be a PNG";
  const n = bytes ? bytes.length : size;
  if (!(n > 0)) return "The signature is empty";
  if (n > MAX_SIGNATURE_BYTES) return "The signature is over the 1 MB limit";
  return null;
}

export function base64ToBytes(b64) {
  const bin = globalThis.atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Accepts raw base64 (what react-native-svg returns) or a data URL.
// Throws when the result is not a PNG within 1 MB. Returns { dataUrl, bytes }.
export function pngDataUrlFromBase64(raw) {
  const b64 = String(raw || "").replace(/^data:image\/png;base64,/, "");
  if (/^data:/.test(b64)) throw new Error("The signature must be a PNG");
  const bytes = base64ToBytes(b64);
  const err = validateSignature({ bytes });
  if (err) throw new Error(err);
  return { dataUrl: `data:image/png;base64,${b64}`, bytes };
}

// Reads a blob's leading bytes when the runtime can; returns undefined otherwise.
export async function peekBytes(blob) {
  try {
    if (blob && typeof blob.arrayBuffer === "function") {
      return new Uint8Array(await blob.arrayBuffer());
    }
  } catch {}
  return undefined;
}
