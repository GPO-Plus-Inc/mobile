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

// SMS delivery of documents: send-document supports channel "email" only.
export const SMS_DOCUMENT_SHARE_ENABLED = false;

// send-document, notify-on-way and the service-report / invoice lists exist only
// in the contract mock today, not in the real API. Off by default. Smoke tests
// turn it on with EXPO_PUBLIC_ENABLE_MOCK_ONLY_ROUTES=1, honored in dev builds
// (__DEV__) and jest only, never in a release build.
export const MOCK_ONLY_ROUTES_ENABLED = false;

export function mockOnlyRoutesEnabled() {
  if (MOCK_ONLY_ROUTES_ENABLED) return true;
  const dev = typeof __DEV__ !== "undefined" ? __DEV__ : false;
  return dev && process.env.EXPO_PUBLIC_ENABLE_MOCK_ONLY_ROUTES === "1";
}
