// Open a document PDF from the list's pdf_url: signed, valid 5 minutes at most, no
// Bearer header, downloads as an attachment. The URL is never stored: the list is
// read fresh right before opening, and an expired link is refetched once.
export const PDF_NOT_READY = "The PDF isn't ready yet.";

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
  await open(got.url);
  return { ok: true, refetched };
}

// Real deps: RN Linking, no Authorization header anywhere.
export function linkingOpen(url) {
  const { Linking } = require("react-native");
  return Linking.openURL(url);
}
export async function headProbe(url, fetchImpl = (...a) => fetch(...a)) {
  const res = await fetchImpl(url, { method: "HEAD" });
  return res.status;
}
