// Hard-off switches for features with no /v1 route yet.
// Jobsite equipment + AI photo identify call the old /api (Uploadcare /_create,
// identify) routes. Contract v1.2 has no equipment presign or identify, so the
// section is not rendered. Flip only when a later contract version adds them.
export const EQUIPMENT_AI_ENABLED = false;

// Sales tab (clients, estimates, quotes): contract v1.2.6 has no /v1 routes for them.
export const SALES_TAB_ENABLED = false;

// Planogram grid (read only, GET /v1/jobs/{id}/planogram, contract v1.2.7). Fully
// built; waiting for Bryan's scope confirmation. To ship it, change this to true.
export const PLANOGRAM_GRID_ENABLED = false;

// PDF open (pdf_url from the document lists, signed, <= 5 minutes, no Bearer).
// Fully built; waiting for Bryan's scope confirmation. To ship it, change this to true.
// (It also needs the mock-only routes below until the lists exist on the real API.)
export const PDF_DOWNLOAD_ENABLED = false;

// Email the service report of a COMPLETED job (POST /v1/send-document, Prism API main a0cb8755, contract 1.2.7).
// The route is served by the real API (apps/api/routes/jobProofRoutes.js:25), so this does not need the
// mock-only flag below and does not depend on PDF_DOWNLOAD_ENABLED. Who sees it is decided by
// roleCapabilities (sendDocument / sendDocumentCustomAddress). Do not merge or ship without Bryan's go-ahead.
export const SEND_DOCUMENT_ENABLED = true;

// SMS delivery of documents: send-document supports channel "email" only.
export const SMS_DOCUMENT_SHARE_ENABLED = false;

// "On my way" (POST /v1/jobs/{jobId}/notify-on-way, contract 1.2.7, openapi.yaml:3201).
// Bryan, Dec 10, 2026: hidden from the MVP and deferred to version 2. The button,
// dialog, and notify call stay in the repo. Release builds are off, and no env var
// can turn them back on. Dev builds and jest (__DEV__) still exercise the code.
// To ship it in version 2, change this to true.
export const NOTIFY_ON_WAY_ENABLED = false;

export function notifyOnWayEnabled() {
  if (NOTIFY_ON_WAY_ENABLED) return true;
  // Release bundles have __DEV__ false. Environment variables are not a switch.
  const dev = typeof __DEV__ !== "undefined" ? __DEV__ : false;
  return dev;
}

// send-document and the service-report / invoice lists exist only
// in the contract mock today, not in the real API. Off by default. Smoke tests
// turn it on with EXPO_PUBLIC_ENABLE_MOCK_ONLY_ROUTES=1, honored in dev builds
// (__DEV__) and jest only, never in a release build.
export const MOCK_ONLY_ROUTES_ENABLED = false;

export function mockOnlyRoutesEnabled() {
  if (MOCK_ONLY_ROUTES_ENABLED) return true;
  const dev = typeof __DEV__ !== "undefined" ? __DEV__ : false;
  return dev && process.env.EXPO_PUBLIC_ENABLE_MOCK_ONLY_ROUTES === "1";
}

// Offline-first (item 64): queue Start / Pause / Complete while offline. OFF until Security clears it
// (Security #31 I1). Off = exactly today's behavior: status changes are online only, nothing is queued.
export const OFFLINE_STATUS_QUEUE_ENABLED = false;
export function offlineStatusQueueEnabled() {
  return OFFLINE_STATUS_QUEUE_ENABLED;
}
