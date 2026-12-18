// Signature bytes for upload, Android-safe.
//
// React Native on Android cannot read a data: URL with fetch() (it fails with
// "Network request failed"), and RN 0.81 cannot build a Blob from raw bytes. So a
// signature PNG (data URL or raw base64 from the pad) is written to a file in the
// app cache with expo-file-system and read back from that file:// URI, the same way
// photos are read from their local file.
//
// Files live under <cache>/signatures/ with a "signature-" name so sign-out and
// account-deletion wipes can find and delete queued ones (wipeLocalData collects
// queued data.uri values under the cache and document directories).
import * as FileSystem from "expo-file-system/legacy";
import { pngDataUrlFromBase64 } from "./uploadRules";

export const SIGNATURE_DIR_NAME = "signatures/";
export const SIGNATURE_FILE_PREFIX = "signature-";

// A problem with the signature or the phone's storage, never a connectivity problem.
export class LocalFileError extends Error {
  constructor(message, { invalid = false } = {}) {
    super(message);
    this.name = "LocalFileError";
    this.local = true;
    this.invalid = invalid;
  }
}
export const isLocalFileError = (e) => Boolean(e && e.local === true);

let counter = 0;

export function signatureDir(fs = FileSystem) {
  const base = fs.cacheDirectory || fs.documentDirectory;
  if (!base) return null;
  return `${base.endsWith("/") ? base : `${base}/`}${SIGNATURE_DIR_NAME}`;
}

export function isSignatureCacheUri(uri, fs = FileSystem) {
  const dir = signatureDir(fs);
  return typeof uri === "string" && !!dir && uri.startsWith(dir) && !uri.includes("..");
}

// Writes a PNG (data URL or raw base64) to a new cache file. Returns { uri, size, base64 }.
// Throws LocalFileError: invalid=true when the input is not a PNG within 1 MB.
export async function writeSignatureFile(raw, fs = FileSystem) {
  let parsed;
  try {
    parsed = pngDataUrlFromBase64(raw);
  } catch {
    throw new LocalFileError("The signature must be a PNG of 1 MB or less", { invalid: true });
  }
  const dir = signatureDir(fs);
  if (!dir) throw new LocalFileError("Signature storage is not available");
  const base64 = parsed.dataUrl.slice("data:image/png;base64,".length);
  counter = (counter + 1) % 1e6;
  const uri = `${dir}${SIGNATURE_FILE_PREFIX}${Date.now()}-${counter}-${Math.random().toString(36).slice(2, 8)}.png`;
  try {
    if (typeof fs.makeDirectoryAsync === "function") {
      await fs.makeDirectoryAsync(dir, { intermediates: true });
    }
    await fs.writeAsStringAsync(uri, base64, { encoding: fs.EncodingType?.Base64 || "base64" });
  } catch {
    // Security L-1: remove a partial file left by a failed write.
    try {
      await fs.deleteAsync(uri, { idempotent: true });
    } catch {}
    throw new LocalFileError("The signature could not be saved on this phone");
  }
  return { uri, size: parsed.bytes.length, base64 };
}

export async function signatureFileExists(uri, fs = FileSystem) {
  try {
    const info = await fs.getInfoAsync(uri);
    return Boolean(info && info.exists);
  } catch {
    return false;
  }
}

// Best-effort delete of one of our own signature cache files. Never throws.
export async function deleteSignatureFile(uri, fs = FileSystem) {
  if (!isSignatureCacheUri(uri, fs)) return false;
  try {
    await fs.deleteAsync(uri, { idempotent: true });
    return true;
  } catch {
    return false;
  }
}

// Reads a local file:// (or content://) URI as a Blob. fetch() handles local files on Android.
export async function blobFromFileUri(uri, fetchImpl = (...a) => fetch(...a)) {
  if (typeof uri !== "string" || /^(data|blob):/i.test(uri)) {
    throw new LocalFileError("Not a local file");
  }
  try {
    const res = await fetchImpl(uri);
    return await res.blob();
  } catch {
    throw new LocalFileError("The file could not be read on this phone");
  }
}

// Security L-1: remove the whole signatures cache folder (sign-out / account deletion),
// including files no queued item references any more. Never throws.
export async function deleteSignatureCacheDir(fs = FileSystem) {
  const dir = signatureDir(fs);
  if (!dir) return false;
  try {
    await fs.deleteAsync(dir, { idempotent: true });
    return true;
  } catch {
    return false;
  }
}
