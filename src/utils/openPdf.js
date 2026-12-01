// Open a document PDF from the list's pdf_url: signed, valid 5 minutes at most, no
// Bearer header, downloads as an attachment. The URL is never stored: the list is
// read fresh right before opening, and an expired link is refetched once.
export const PDF_NOT_READY = "The PDF isn't ready yet.";
export const PDF_BAD_LINK = "This document link can't be opened safely. Please try again later or contact support.";

// Only https: links may be opened (no http:, file:, javascript:, intent:, tel:, app schemes).
export function isSafePdfUrl(url) {
  return (
    typeof url === "string" &&
    /^https:\/\/[^/?#\s@]+(?:[/?#]|$)/i.test(url) &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u0020\u007f]/.test(url)
  );
}

const EXPIRED = new Set([401, 403, 404, 410]);

// deps: { list: () => Promise<{ok, data:{reports|invoices}}>, kind, id,
//         open: (url) => Promise, probe?: (url) => Promise<number|null> }
export async function openDocumentPdf({ kind, id, list, open, probe }) {
  const pick = async () => {
    const r = await list();
    if (!r.ok) return { error: r.data?.error || "Could not load the document." };
    const docs = (kind === "invoice" ? r.data.invoices : r.data.reports) || [];
    const doc = docs.find((d) => String(d.id) === String(id));
    if (!doc) return { error: "Document not found." };
    if (!doc.pdf_url) return { error: PDF_NOT_READY };
    if (!isSafePdfUrl(doc.pdf_url)) return { error: PDF_BAD_LINK };
    return { url: doc.pdf_url };
  };

  let got = await pick();
  if (got.error) return { ok: false, error: got.error };
  let refetched = false;
  if (probe) {
    let status = null;
    try {
      status = await probe(got.url);
    } catch {}
    if (status != null && EXPIRED.has(status)) {
      refetched = true;
      got = await pick();
      if (got.error) return { ok: false, error: got.error };
    }
  }
  try {
    await open(got.url);
  } catch (e) {
    return { ok: false, error: e && e.message === PDF_BAD_LINK ? PDF_BAD_LINK : "Could not open the PDF." };
  }
  return { ok: true, refetched };
}

// Real deps: RN Linking, no Authorization header anywhere.
export function linkingOpen(url) {
  // Defense in depth: refuse non-https even if a caller skips openDocumentPdf.
  if (!isSafePdfUrl(url)) return Promise.reject(new Error(PDF_BAD_LINK));
  const { Linking } = require("react-native");
  return Linking.openURL(url);
}
export async function headProbe(url, fetchImpl = (...a) => fetch(...a)) {
  const res = await fetchImpl(url, { method: "HEAD" });
  return res.status;
}
