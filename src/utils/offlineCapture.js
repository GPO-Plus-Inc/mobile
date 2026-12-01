// Offline capture: photos and signatures go through the existing offline queue
// (JPEG / PNG rules checked first, stable Idempotency-Key assigned by the queue).
import { validatePhoto, validateSignature, pngDataUrlFromBase64 } from "./uploadRules";

export const SAVED_OFFLINE_MESSAGE = "Saved. It will upload when you're back online.";

export function isNetworkError(error) {
  if (!error) return false;
  if (error.name === "AbortError") return true;
  return (
    error instanceof TypeError ||
    /network request failed|failed to fetch|network error|timeout|timed out/i.test(
      String(error.message || ""),
    )
  );
}

// Returns an error string or null after queueing the photo (already a JPEG).
export async function queuePhotoOffline(queue, { jobId, uri, size, caption, purpose }) {
  const bad = validatePhoto({ size, contentType: "image/jpeg" });
  if (bad) return { ok: false, error: bad };
  const id = await queue({ jobId, uri, contentType: "image/jpeg", caption, purpose });
  return { ok: true, id };
}

// `dataUrl` must be a real PNG of 1 MB or less.
export async function queueSignatureOffline(queue, { jobId, dataUrl, signerName }) {
  const { bytes } = pngDataUrlFromBase64(dataUrl); // throws if not PNG / over 1 MB
  const bad = validateSignature({ bytes });
  if (bad) return { ok: false, error: bad };
  const id = await queue({ jobId, dataUrl, signer_name: signerName });
  return { ok: true, id };
}
