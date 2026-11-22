// Hard-off switches for features with no /v1 route yet.
// Jobsite equipment + AI photo identify call the old /api (Uploadcare /_create,
// identify) routes. Contract v1.2 has no equipment presign or identify, so the
// section is not rendered. Flip only when a later contract version adds them.
export const EQUIPMENT_AI_ENABLED = false;

// Sales tab (clients, estimates, quotes): contract v1.2.6 has no /v1 routes for them.
export const SALES_TAB_ENABLED = false;

// Planogram grid: /v1 has only { planogramId, completed } progress and no per-cell
// schema or assigned-planogram source, so the cell UI cannot run on /v1.
export const PLANOGRAM_GRID_ENABLED = false;

// PDF download: /v1/*/pdf needs the Bearer header, which a browser or Linking
// cannot send, and no file/share module is installed.
export const PDF_DOWNLOAD_ENABLED = false;

// SMS delivery of documents: send-document supports channel "email" only.
export const SMS_DOCUMENT_SHARE_ENABLED = false;
