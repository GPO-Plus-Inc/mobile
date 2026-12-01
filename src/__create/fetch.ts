import { apiClient } from '../api';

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

const isAppApiURL = (url: string) => {
  if (
    url.startsWith('/api/') ||
    url.startsWith('/v1/') ||
    url === '/api' ||
    url === '/v1'
  ) {
    return true;
  }
  const base = process.env.EXPO_PUBLIC_API_BASE_URL;
  if (base) {
    const normalized = base.replace(/\/+$/, '');
    if (url === normalized || url.startsWith(`${normalized}/`)) {
      return true;
    }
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
  if (isAppApiURL(url)) {
    return apiClient.request(url, init);
  }
  return originalFetch(input, init);
};

export default fetchToWeb;
