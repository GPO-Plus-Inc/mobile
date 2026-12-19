// Offline capture: photos and signatures go through the existing offline queue
// (JPEG / PNG rules checked first, stable Idempotency-Key assigned by the queue).
import { validatePhoto, validateSignature, pngDataUrlFromBase64 } from "./uploadRules";
import { customerReviewFields } from "./customerReview";

export const SAVED_OFFLINE_MESSAGE = "Saved. It will upload when you're back online.";

// Only a real connectivity failure (the request never got an answer from the API or the
// storage host) counts as offline. Local problems are never "offline":
//  - LocalFileError (signature/photo file could not be written or read on the phone)
//  - errors tagged local/invalid, or carrying an HTTP status (the server answered)
//  - validation messages and bad data:/blob: reads.
const NETWORK_MESSAGE =
  /network request failed|failed to fetch|network error|timeout|timed out|unable to resolve host|connection (refused|reset|abort)|internet connection appears to be offline|could not connect/i;

export function isNetworkError(error) {
  if (!error) return false;
  if (error.local === true || error.invalid === true) return false;
  if (typeof error.status === "number" && error.status > 0) return false;
  if (error.name === "AbortError") return true;
  const msg = String(error.message || "");
  if (/^(data|blob):/i.test(String(error.url || ""))) return false;
  if (error instanceof TypeError) {
    // fetch() rejects with a TypeError for network failures; a TypeError without a
    // network-looking message is a programming error, not connectivity.
    return msg === "" || NETWORK_MESSAGE.test(msg) || /network/i.test(msg);
  }
  return NETWORK_MESSAGE.test(msg);
}

// Returns an error string or null after queueing the photo (already a JPEG).
export async function queuePhotoOffline(queue, { jobId, uri, size, caption, purpose }) {
  const bad = validatePhoto({ size, contentType: "image/jpeg" });
  if (bad) return { ok: false, error: bad };
  const id = await queue({ jobId, uri, contentType: "image/jpeg", caption, purpose });
  return { ok: true, id };
}

// `dataUrl` must be a real PNG of 1 MB or less.
// Optional review ({ customerRating, customerFeedback }) is kept on the queued item so the
// sync drain can send it with the signature later.
export async function queueSignatureOffline(queue, { jobId, dataUrl, signerName, review }) {
  const { bytes } = pngDataUrlFromBase64(dataUrl); // throws if not PNG / over 1 MB
  const bad = validateSignature({ bytes });
  if (bad) return { ok: false, error: bad };
  const id = await queue({ jobId, dataUrl, signer_name: signerName, ...customerReviewFields(review) });
  return { ok: true, id };
}
