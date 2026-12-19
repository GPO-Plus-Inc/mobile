// Open, download, or print a document PDF from the list's pdf_url: signed, valid 5 minutes at
// most, no Bearer header. The URL is never stored: the list is read fresh right before opening.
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
export const PDF_LOAD_FAILED = "Could not load the service report PDF.";
export const PDF_DOWNLOAD_FAILED = "Could not download the service report PDF.";
export const PDF_PRINT_FAILED = "Could not open the service report for printing.";
export const PDF_DOWNLOAD_READY = "PDF downloaded.";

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

// Sanitized local filename for a downloaded service report PDF.
export function safeReportFileName(report) {
  const raw = String(report?.report_number || report?.id || "latest");
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || "latest";
  return `service-report-${clean}.pdf`;
}

// Read the service report list fresh and validate the latest signed pdf_url.
// Never returns raw server error messages; always uses fixed copy.
export async function fetchLatestServiceReportPdf({ list, baseUrl }) {
  let r;
  try {
    r = await list();
  } catch {
    return { ok: false, error: PDF_LOAD_FAILED };
  }
  if (!r || !r.ok) return { ok: false, error: PDF_LOAD_FAILED };
  const reports = Array.isArray(r.data?.reports) ? r.data.reports : [];
  const doc = reports.find((d) => d && d.pdf_url) || reports[0];
  if (!doc || !doc.pdf_url) return { ok: false, error: PDF_NOT_READY };
  const safe = baseUrl !== undefined ? isSafePdfUrl(doc.pdf_url, baseUrl) : isSafePdfUrl(doc.pdf_url);
  if (!safe) return { ok: false, error: PDF_BAD_LINK };
  return { ok: true, url: doc.pdf_url, report: doc };
}

// Security L-1 (PR #75): downloaded service report PDFs (customer PII) live in a dedicated cache
// subfolder so sign-out and account-deletion wipes can remove all of them at once
// (wipeLocalData.deleteQueuedFiles), together with any legacy <cache>/service-report-*.pdf files.
export const SERVICE_REPORT_DIR_NAME = "service-reports/";
export const SERVICE_REPORT_FILE_RE = /^service-report-[A-Za-z0-9_-]*\.pdf$/;

function withSlash(dir) {
  return dir.endsWith("/") ? dir : `${dir}/`;
}

export function serviceReportDir(fs) {
  const base = fs.cacheDirectory || fs.documentDirectory;
  if (!base) return null;
  return `${withSlash(base)}${SERVICE_REPORT_DIR_NAME}`;
}

async function defaultDownloadPdf(url, fileName) {
  if (!isSafePdfUrl(url)) throw new Error(PDF_BAD_LINK);
  const FileSystem = require("expo-file-system/legacy");
  const dir = serviceReportDir(FileSystem);
  if (!dir) throw new Error(PDF_DOWNLOAD_FAILED);
  // fileName comes from safeReportFileName ([A-Za-z0-9_-] only), so it cannot leave the folder.
  const safeName = SERVICE_REPORT_FILE_RE.test(fileName) ? fileName : "service-report-latest.pdf";
  const destUri = `${dir}${safeName}`;
  try {
    if (typeof FileSystem.makeDirectoryAsync === "function") {
      await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
    }
  } catch {}
  // No Authorization header: signed pdf_url is self-authenticated.
  let res;
  try {
    res = await FileSystem.downloadAsync(url, destUri);
  } catch (e) {
    // Network drop mid-download: remove the partial file (Security Info, PR #75).
    try {
      await FileSystem.deleteAsync(destUri, { idempotent: true });
    } catch {}
    throw e;
  }
  if (!res || typeof res.status !== "number" || res.status < 200 || res.status >= 300) {
    try {
      await FileSystem.deleteAsync(destUri, { idempotent: true });
    } catch {}
    throw new Error(PDF_DOWNLOAD_FAILED);
  }
  return res.uri || destUri;
}

// Security L-1 (PR #75): remove every downloaded service report PDF (the service-reports/ cache
// folder and legacy <cache|docs>/service-report-*.pdf files) on sign-out / account deletion.
// Best-effort; never throws.
export async function deleteServiceReportCacheFiles(fs) {
  const FileSystem = fs || require("expo-file-system/legacy");
  const bases = [...new Set([FileSystem.cacheDirectory, FileSystem.documentDirectory].filter((d) => typeof d === "string" && d))];
  for (const rawBase of bases) {
    const base = withSlash(rawBase);
    // Only when the folder exists (and only if existence can be checked), so the wipe does not
    // issue a delete for a folder that was never created.
    try {
      if (typeof FileSystem.getInfoAsync === "function") {
        const info = await FileSystem.getInfoAsync(`${base}${SERVICE_REPORT_DIR_NAME}`);
        if (info && info.exists) {
          await FileSystem.deleteAsync(`${base}${SERVICE_REPORT_DIR_NAME}`, { idempotent: true });
        }
      }
    } catch {}
    if (typeof FileSystem.readDirectoryAsync !== "function") continue;
    let names = [];
    try {
      names = await FileSystem.readDirectoryAsync(base);
    } catch {
      continue;
    }
    for (const name of Array.isArray(names) ? names : []) {
      if (typeof name !== "string" || !SERVICE_REPORT_FILE_RE.test(name)) continue;
      try {
        await FileSystem.deleteAsync(`${base}${name}`, { idempotent: true });
      } catch {}
    }
  }
  return true;
}

async function defaultOpenDownloadedPdf(localUri, fallbackUrl) {
  const { Linking, Platform, Share } = require("react-native");
  if (Platform.OS === "android") {
    try {
      const FileSystem = require("expo-file-system/legacy");
      const contentUri = await FileSystem.getContentUriAsync(localUri);
      await Linking.openURL(contentUri);
      return;
    } catch {
      // Fallback to browser/viewer if no Android PDF intent handler accepted the content URI.
      const WebBrowser = require("expo-web-browser");
      await WebBrowser.openBrowserAsync(fallbackUrl);
      return;
    }
  }
  await Share.share({ url: localUri, title: "Service Report PDF" });
}

// MQA-15: Download the signed service report PDF locally (no Bearer) and open/share it.
export async function downloadServiceReportPdf({
  list,
  baseUrl,
  downloadFile = defaultDownloadPdf,
  openDownloaded = defaultOpenDownloadedPdf,
}) {
  const fetched = await fetchLatestServiceReportPdf({ list, baseUrl });
  if (!fetched.ok) return fetched;
  const fileName = safeReportFileName(fetched.report);
  let localUri;
  try {
    localUri = await downloadFile(fetched.url, fileName);
  } catch (e) {
    return {
      ok: false,
      error: e && e.message === PDF_BAD_LINK ? PDF_BAD_LINK : PDF_DOWNLOAD_FAILED,
    };
  }
  try {
    await openDownloaded(localUri, fetched.url);
  } catch {
    return { ok: false, error: PDF_DOWNLOAD_FAILED };
  }
  return { ok: true, uri: localUri };
}

async function defaultOpenForPrint(url) {
  if (!isSafePdfUrl(url)) throw new Error(PDF_BAD_LINK);
  try {
    const WebBrowser = require("expo-web-browser");
    if (typeof WebBrowser.openBrowserAsync === "function") {
      await WebBrowser.openBrowserAsync(url);
      return;
    }
  } catch {
    // Fall back to Linking.openURL if Chrome Custom Tabs / WebBrowser fails.
  }
  const { Linking } = require("react-native");
  await Linking.openURL(url);
}

// MQA-15: Open the signed service report PDF in the system browser/PDF viewer so Android's
// native Print dialog can print directly to a paired Bluetooth printer (no new native module).
export async function printServiceReportPdf({
  list,
  baseUrl,
  openForPrint = defaultOpenForPrint,
}) {
  const fetched = await fetchLatestServiceReportPdf({ list, baseUrl });
  if (!fetched.ok) return fetched;
  try {
    await openForPrint(fetched.url);
  } catch (e) {
    return {
      ok: false,
      error: e && e.message === PDF_BAD_LINK ? PDF_BAD_LINK : PDF_PRINT_FAILED,
    };
  }
  return { ok: true };
}
