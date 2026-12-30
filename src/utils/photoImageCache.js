// vc27: stable expo-image cache keys for the Photos gallery and lightbox.
// GET /v1/photos returns presigned S3 URLs (X-Amz-Date / X-Amz-Signature change on every list
// response, X-Amz-Expires 300), so the URL itself is a new cache key on every load and the disk
// cache never hits. Keying by the signed-in user, the photo id and the variant keeps the key stable.
// The user id is part of the key because normal sign-out (clearUserDataOnSignOut) does not clear
// expo-image's disk cache; only the account-deletion wipe (wipeLocalData) does. With the user id in
// the key, the next user on the same device never reads the previous user's cached image.
// Returns undefined when either id is missing, so expo-image falls back to its default (URL) key.

function idPart(v) {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string") return "";
  const s = v.trim();
  return s && s.length <= 128 && !/[\s:]/.test(s) ? s : "";
}

export function photoImageCacheKey(userId, photoId, variant) {
  const u = idPart(userId);
  const p = idPart(photoId);
  if (!u || !p) return undefined;
  return "photo:" + u + ":" + p + ":" + (variant === "full" ? "full" : "thumb");
}
