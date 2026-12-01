import { apiClient } from '../api';
import { getApiBaseUrl } from '../api/config';
import {
  assertUrlAllowedForEnvironment,
  getApiEnvironment,
  isProductionApiHost,
  isSameApiOrigin,
} from '../api/environments';

// Bind the platform fetch at module load, before polyfills swap globalThis.fetch
// for this wrapper. Using the live global here would recurse.
const originalFetch: typeof fetch = globalThis.fetch.bind(globalThis);

const getURLFromArgs = (...args: Parameters<typeof fetch>) => {
  const [urlArg] = args;
  let url: string | null;
  if (typeof urlArg === 'string') {
    url = urlArg;
  } else if (typeof urlArg === 'object' && urlArg !== null) {
    url = (urlArg as Request).url;
  } else {
    url = null;
  }
  return url;
};

const isFileURL = (url: string) => {
  return url.startsWith('file://') || url.startsWith('data:');
};

const currentApiBase = () => {
  try {
    return getApiBaseUrl().replace(/\/+$/, '');
  } catch {
    const base = process.env.EXPO_PUBLIC_API_BASE_URL;
    return typeof base === 'string' && base.trim()
      ? base.trim().replace(/\/+$/, '')
      : '';
  }
};

const isAppApiURL = (url: string) => {
  if (
    url.startsWith('/api/') ||
    url.startsWith('/v1/') ||
    url === '/api' ||
    url === '/v1'
  ) {
    return true;
  }
  const normalized = currentApiBase();
  // Same-origin only. A prefix match would treat
  // https://stage-api.prismplus.ai@api.prismplus.ai/... as first-party.
  if (normalized && isSameApiOrigin(url, normalized)) {
    return true;
  }
  return false;
};

/**
 * First-party /api and /v1 requests go through the v1 API client so the
 * Bearer token comes from secure storage. Tokens are never read here and
 * are never added to third-party or WebView requests.
 */
const fetchToWeb: typeof fetch = async function fetchToWeb(input, init) {
  const url = getURLFromArgs(input, init);
  if (!url) {
    return originalFetch(input, init);
  }
  if (isFileURL(url)) {
    return originalFetch(input, init);
  }
  // Stage mode must never reach production, even via a raw fetch that
  // skipped the API client (absolute photo / upload / leftover URLs).
  if (getApiEnvironment() === 'stage' && isProductionApiHost(url)) {
    assertUrlAllowedForEnvironment(url);
  }
  if (isAppApiURL(url)) {
    return apiClient.request(url, init);
  }
  return originalFetch(input, init);
};

export default fetchToWeb;
