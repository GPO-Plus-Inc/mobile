// Identity of the signed-in user for the offline queue, from the session profile (/v1/me).
// The API origin is part of the identity (F6): the same user id on stage and prod is not the same session.
// Shared by useOfflineSync (stamps queued ops) and usePhotoCapture (QA PR #85 M-3: restored queued
// photo thumbnails must compare against exactly the same owner, origin included).
import { ownerFromProfile, apiOrigin } from "@/api/offlineQueue";
import { useAuthStore } from "@/utils/auth/store";
import { getApiBaseUrl } from "@/api/config";

export function currentOwner() {
  const owner = ownerFromProfile(useAuthStore.getState().user);
  if (!owner) return null;
  const origin = apiOrigin(getApiBaseUrl);
  return origin ? { ...owner, origin } : owner;
}

export default currentOwner;
