// PUT the bytes of an upload grant. The session Bearer goes only to our own API
// host (the local-disk backend, /v1/uploads/local/{token}); presigned S3 URLs
// must never see it.
import { getApiBaseUrl, resolveApiUrl } from "./config";
import { isSameApiOrigin } from "./environments";

export function isSameApiHost(uploadUrl, baseUrl) {
  if (!baseUrl) return false;
  // Protocol-relative (`//host/...`) is absolute, even when this helper
  // is called directly without resolveApiUrl (Security #27 I2). Relative
  // /v1 and /api upload paths still count as the API host via
  // isSameApiOrigin.
  return isSameApiOrigin(uploadUrl, baseUrl);
}

export function createUploadPut({
  getBaseUrl = getApiBaseUrl,
  getAccessToken,
  fetchImpl = (...a) => fetch(...a),
} = {}) {
  return async function putUpload(uploadUrl, init = {}) {
    const baseUrl = getBaseUrl();
    const url = resolveApiUrl(uploadUrl, baseUrl);
    const headers = { ...(init.headers || {}) };
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === "authorization") delete headers[k];
    }
    if (isSameApiHost(url, baseUrl)) {
      const token = await getAccessToken();
      if (token) headers.Authorization = `Bearer ${token}`;
    }
    return fetchImpl(url, { ...init, headers });
  };
}

let shared;
export function putUpload(uploadUrl, init) {
  if (!shared) {
    // Lazy so tests that never upload do not load secure storage.
    const { tokenStorage } = require("./tokenStorage");
    shared = createUploadPut({ getAccessToken: () => tokenStorage.getAccessToken() });
  }
  return shared(uploadUrl, init);
}
