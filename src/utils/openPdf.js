// Open a document PDF from the list's pdf_url: signed, valid 5 minutes at most, no
// Bearer header, downloads as an attachment. The URL is never stored: the list is
// read fresh right before opening.
//
// Security Info (#36 review): there is NO pre-open request. The old HEAD probe went through the app's
// fetch wrapper, which attaches the login token to first-party /v1 URLs (so it sent the Bearer to the
// public signed route), and it could use up one of the link's 5 uses. A no-token HEAD cannot be proven
// to leave the use counter alone, so the probe is dropped rather than rewritten. The link was read a
// moment ago and lives up to 5 minutes; if it has expired by the time the browser opens it, the user
// taps again and the list is read fresh.
import { getApiBaseUrl } from "../api/config";
import { isSameApiOrigin } from "../api/environments";

export const PDF_NOT_READY = "The PDF isn't ready yet.";
export const PDF_BAD_LINK = "This document link can't be opened safely. Please try again later or contact support.";

export const PDF_PATH_PREFIX = "/v1/documents/pdf/";

function apiBaseForPdf() {
  try {
    return getApiBaseUrl();
  } catch {
    return null;
  }
}

// Security L2 (#36 review): a pdf_url is accepted only when it points at OUR API host over https and
// under /v1/documents/pdf/<token>. No other host (including look-alike or non-ASCII hosts), scheme, port,
// userinfo, backslash, dot-segment or fragment passes. With no resolvable API base the link is refused.
// baseUrl is a test seam; the app always uses the active API origin.
export function isSafePdfUrl(url, baseUrl = apiBaseForPdf()) {
  if (typeof url !== "string" || typeof baseUrl !== "string" || !baseUrl) return false;
  // No controls, spaces, backslashes or non-ASCII anywhere in the link.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f\\]|[^\u0000-\u007f]/.test(url)) return false;
  const m = url.match(/^https:\/\/([^/?#@]+)(\/[^?#]*)(\?[^#]*)?$/i);
  if (!m) return false;
  // Same host, same port, same scheme as the active API origin (https only, even if a dev base is http).
  if (!/^https:\/\//i.test(baseUrl.trim())) return false;
  if (!isSameApiOrigin(url, baseUrl)) return false;
  // Exact authority too: no trailing-dot host, no explicit :443.
  const baseAuthority = (baseUrl.trim().match(/^https:\/\/([^/?#]+)/i) || [])[1];
  if (!baseAuthority || baseAuthority.toLowerCase() !== m[1].toLowerCase()) return false;
  const basePath = baseUrl.trim().replace(/^https:\/\/[^/?#]+/i, "").replace(/\/+$/, "").replace(/\/v1$/i, "");
  const path = m[2];
  const prefix = `${basePath}${PDF_PATH_PREFIX}`;
  if (!path.startsWith(prefix)) return false;
  const token = path.slice(prefix.length);
  // Exactly one non-empty segment: no extra slashes, encoded slashes or backslashes, or dot-segments.
  if (!token || token === "." || token === ".." || /[/]|%2f|%5c|%2e%2e|%00/i.test(token)) return false;
  return true;
}

// deps: { list: () => Promise<{ok, data:{reports|invoices}}>, kind, id,
//         open: (url) => Promise }
export async function openDocumentPdf({ kind, id, list, open }) {
  const r = await list();
  if (!r.ok) return { ok: false, error: r.data?.error || "Could not load the document." };
  const docs = (kind === "invoice" ? r.data.invoices : r.data.reports) || [];
  const doc = docs.find((d) => String(d.id) === String(id));
  if (!doc) return { ok: false, error: "Document not found." };
  if (!doc.pdf_url) return { ok: false, error: PDF_NOT_READY };
  if (!isSafePdfUrl(doc.pdf_url)) return { ok: false, error: PDF_BAD_LINK };
  try {
    await open(doc.pdf_url);
  } catch (e) {
    return { ok: false, error: e && e.message === PDF_BAD_LINK ? PDF_BAD_LINK : "Could not open the PDF." };
  }
  return { ok: true };
}

// Real deps: RN Linking, no Authorization header anywhere.
export function linkingOpen(url) {
  // Defense in depth: refuse non-https even if a caller skips openDocumentPdf.
  if (!isSafePdfUrl(url)) return Promise.reject(new Error(PDF_BAD_LINK));
  const { Linking } = require("react-native");
  return Linking.openURL(url);
}
