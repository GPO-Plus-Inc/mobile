// Hard-off switches for features with no /v1 route yet.
// Jobsite equipment + AI photo identify call the old /api (Uploadcare /_create,
// identify) routes. Contract v1.2 has no equipment presign or identify, so the
// section is not rendered. Flip only when a later contract version adds them.
export const EQUIPMENT_AI_ENABLED = false;
