// LD-001 (Rev. 2 – DRAFT, 12/29/2026) Driver Daily Vehicle Checklist (Start and End of Day)
// Source: /workspace/prism/specs/LD-001-driver-daily-vehicle-checklist-rev2.txt
// Contract: /workspace/prism/handoff/dsd-vehicle-management/CONTRACT.md

export const VEHICLE_INSPECTION_PHASES = Object.freeze({
  START_OF_DAY: "start_of_day",
  END_OF_DAY: "end_of_day",
});

export const VEHICLE_INSPECTION_RESULTS = Object.freeze({
  PASS: "pass",
  FAIL: "fail",
});

export const VEHICLE_SERVICE_STATUS = Object.freeze({
  IN_SERVICE: "in_service",
  OUT_OF_SERVICE: "out_of_service",
});

export const VEHICLE_CHECKLIST_LIMITS = Object.freeze({
  MIN_MILEAGE: 0,
  MAX_MILEAGE: 10_000_000,
  MAX_FAIL_NOTE: 1000,
  MAX_GENERAL_NOTES: 2000,
  MAX_SIGN_OFF_NAME: 100,
  MAX_PHOTOS_PER_FAILED_GROUP: 5,
  MAX_OCCURRED_AT_AGE_DAYS: 7,
});

// Verbatim groups and key items from LD-001 Rev. 2 Daily Vehicle Inspection Sign-Off Sheet
// aligned with CONTRACT.md group keys.
export const VEHICLE_INSPECTION_GROUPS = Object.freeze([
  Object.freeze({
    key: "exterior_visibility",
    number: 1,
    label: "Exterior & Visibility",
    items:
      "Bodywork, windshield, windows, mirrors, wiper blades, license plate clean and intact",
    phases: Object.freeze(["start_of_day", "end_of_day"]),
  }),
  Object.freeze({
    key: "tires_wheels_spare",
    number: 2,
    label: "Tires, Wheels & Spare",
    items:
      "Tire pressure, tread, condition; wheels and lug nuts secure; spare tire and jack on board",
    phases: Object.freeze(["start_of_day", "end_of_day"]),
  }),
  Object.freeze({
    key: "cargo_doors_load",
    number: 3,
    label: "Cargo Doors & Load",
    items:
      "Side and rear cargo doors open, latch, and lock; load balanced and secured",
    phases: Object.freeze(["start_of_day", "end_of_day"]),
  }),
  Object.freeze({
    key: "fluids_leaks_exhaust",
    number: 4,
    label: "Fluids, Leaks & Exhaust",
    items:
      "Oil, coolant, brake & washer fluid; no leaks underneath; exhaust secure, no fumes",
    phases: Object.freeze(["start_of_day", "end_of_day"]),
  }),
  Object.freeze({
    key: "exterior_lights",
    number: 5,
    label: "All Exterior Lights",
    items:
      "Headlights, brake lights, turn signals, hazard, reverse, and marker lights (if equipped)",
    phases: Object.freeze(["start_of_day", "end_of_day"]),
  }),
  Object.freeze({
    key: "cab_brakes_steering",
    number: 6,
    label: "Cab, Brakes & Steering",
    items:
      "Mirrors, headrest, seat belt, warning lights, horn, wipers/washers, fuel, service & parking brakes, steering",
    phases: Object.freeze(["start_of_day", "end_of_day"]),
  }),
  Object.freeze({
    key: "documents_safety_kit",
    number: 7,
    label: "Documents & Safety Kit",
    items:
      "Current registration & proof of insurance; fire extinguisher, first aid kit, warning triangles",
    phases: Object.freeze(["start_of_day", "end_of_day"]),
  }),
  Object.freeze({
    key: "end_of_day_check_in",
    number: 8,
    label: "End-of-Day Check-In",
    items:
      "Tank fueled, trash emptied (company dumpster), bring-backs & route sheet done, keys left in warehouse",
    phases: Object.freeze(["end_of_day"]),
  }),
]);

export function groupsForPhase(phase, serverGroups) {
  const source =
    Array.isArray(serverGroups) && serverGroups.length > 0
      ? serverGroups
      : VEHICLE_INSPECTION_GROUPS;
  return source
    .filter((g) => !Array.isArray(g.phases) || g.phases.includes(phase))
    .slice()
    .sort((a, b) => (a.number || 0) - (b.number || 0));
}

// Section 6. SAFETY & QUALITY (verbatim from LD-001 Rev. 2)
export const DO_NOT_DRIVE_HEADLINE =
  "DO NOT DRIVE if any safety-critical defect is found—notify the Warehouse Manager immediately with photos and details.";

export const SAFETY_CRITICAL_DEFECTS = Object.freeze([
  "Service brake or parking brake failure, grinding, or a soft/unresponsive brake pedal.",
  "Steering defect, binding, or excessive play.",
  "Flat, severely underinflated, or damaged tire, damaged wheel, or missing/loose lug nuts.",
  "Active major fluid leak (oil, coolant, brake fluid, or fuel) or exhaust fumes entering the cab.",
  "Inoperable headlights, brake lights, turn signals, hazard lights, horn, or wipers/windshield visibility issue that makes driving unsafe.",
  "Cargo doors or latches that will not close and secure the load, or an inoperable driver seat belt.",
]);

export const OUT_OF_SERVICE_RULE =
  "An out-of-service vehicle may not return to route duty until repaired or cleared by the Warehouse Manager.";

// Full readable LD-001 Rev. 2 guidance sections
export const VEHICLE_CHECKLIST_GUIDANCE_SECTIONS = Object.freeze([
  Object.freeze({
    id: "overview",
    title: "Overview, Scope & Roles (LD-001 Rev. 2)",
    items: Object.freeze([
      "SOP Number: LD-001 (Rev. 2 – DRAFT, Effective 12/29/2026) — For Use By: Drivers.",
      "Purpose: Make sure drivers leave each day with a correct route sheet, a safely loaded vehicle that has passed a complete pre-trip safety inspection, and a plan for weather and emergencies; keep unsafe vehicles off the road; and make sure each vehicle comes back fueled, clean, inspected, and ready for the next route, with bring-back counts recorded and any vehicle issues reported.",
      "Scope: Applies to all DSD drivers across all company fleet vans and SUVs (Lubbock and hub locations) at the start of each route day, before leaving the warehouse (Part A), and at the end of each route day (Part B).",
      "Drivers: Review the route sheet, load and secure the product, complete the start-of-day pre-trip inspection and sign-off sheet, and report route discrepancies, warning lights, safety defects, and accidents immediately. Do not drive a vehicle with a safety-critical defect. At the end of the day, fuel, clean, and inspect the vehicle, finish the sign-off sheet, complete bring-back counts, put bring-backs away, leave keys inside the warehouse, turn in fuel and expense receipts weekly, and report any damage or issues.",
      "Warehouse Manager (supervisor): Packs the route boxes, receives reports of route sheet discrepancies, warning lights, vehicle defects, damage (with photos), and accidents, decides whether a vehicle is safe to drive or must be held out of service, schedules service with Premier Auto (Lubbock) or a local shop (hub vans), and logs repairs in the DistroPlus Fleet sheet.",
      "Materials & Systems: FSM (service appointments), DSD Weekly Schedule 2026, WEX fuel card, Daily Vehicle Inspection Sign-Off Sheet, and DistroPlus Fleet sheet (Fleet folder on the shared drive).",
    ]),
  }),
  Object.freeze({
    id: "part-a",
    title: "Part A — Start of Day: Check-In, Loading & Pre-Trip",
    items: Object.freeze([
      "Review Route Sheet: Ensure the route sheet is accurate and corresponds with the products being delivered. Communicate any discrepancies to the Warehouse Manager before leaving the warehouse. Check for special instructions or delivery time windows, and confirm all destinations are correct and in the right order.",
      "Load Items: Packed route boxes are on your shelf by the back door. Organize items by priority and weight distribution to maintain vehicle balance. Secure all items using straps, nets, or other appropriate methods to prevent shifting during transport. Double-check that all items loaded match the route sheet.",
      "Exterior Walk-Around — Bodywork, glass & wipers: Check the body, windshield, and windows for cracks or damage, and check windshield wiper blades for wear.",
      "Exterior Walk-Around — Cleanliness & visibility: Make sure the windshield, windows, mirrors, lights, and license plate are clean and unobstructed.",
      "Exterior Walk-Around — Tires, wheels & spare: Check all tires for proper inflation, tread depth, and damage; inspect wheels and lug nuts for cracks, rust trails, or loose/missing nuts; confirm the spare tire and jack are on board.",
      "Exterior Walk-Around — Cargo doors & locks: Check that all side and rear cargo doors open, close, latch, and lock securely.",
      "Exterior Walk-Around — Fluids, leaks & exhaust: Check fluid levels (engine oil, coolant, brake fluid, and windshield washer fluid), look underneath the vehicle for any fluid leaks, and check the exhaust for hanging parts, unusual noise, or fumes.",
      "Exterior Walk-Around — Lights: Turn on and verify all exterior lights—headlights, brake lights, turn signals, hazard lights, reverse lights, and marker lights (where equipped).",
      "Cab, Documents & Safety Equipment — Cab setup: Especially in shared or backup vans, adjust mirrors and headrest for clear visibility and check that the seat belt latches, retracts, and is free of fraying.",
      "Cab — Controls & warning lights: Start the vehicle and check for any dashboard warning lights. Test the horn, windshield wipers and washers, and check the fuel level.",
      "Cab — Brakes & steering: Test the service brakes, parking brake, and steering before pulling onto the road; confirm there is no pulling, excessive play, grinding, or soft pedal.",
      "Cab — Vehicle documents & safety kit: Confirm current vehicle registration and proof of insurance are in the vehicle, and that the fire extinguisher, first aid kit, and warning triangles are on board and in good condition.",
      "Sign-off: Record the start-of-day inspection results and starting mileage before leaving.",
      "Warming Up Vehicle: Modern engines typically need only about 30 seconds to a minute of idling before driving. Defrost and clear windows for visibility, limit excessive idle time, drive gently until warm, and consult your vehicle's owner manual for cold weather recommendations.",
      "Weather & Emergencies: Check the weather forecast, adjust driving habits (reduce speed, increase following distance), and stay informed about road closures or detours. Know the location and use of emergency equipment. In case of an accident, ensure safety first, call emergency services if needed, and report the incident to the company immediately.",
    ]),
  }),
  Object.freeze({
    id: "part-b",
    title: "Part B — End of Day: Vehicle Check-In",
    items: Object.freeze([
      "Fuel Check: Ensure the vehicle is filled with gas. Keep fuel and expense receipts and turn them in weekly (the South Dakota hub driver mails receipts using the prepaid return label, per LM-013).",
      "Trash Disposal: Empty all trash from the vehicle and return product container(s). Use our own dumpster, not the one across the street.",
      "Vehicle Inspection: Complete a walk-around inspection, check for any damage(s), look for leaks, and verify tire pressure for any low tires. Notify the Warehouse Manager ASAP of any damage, warning lights, leaks, low tires, or other issues, and send photo(s) along with details via email and/or text.",
      "Sign-Off: Record the ending mileage, end-of-day inspection results, and signature on the Daily Vehicle Inspection Sign-Off Sheet.",
      "Route Sheet Management & Return Items: Complete bring-back counts and note any pertinent information on the route sheet. Place bring-backs in the assigned area.",
      "Next Shift & Keys: Load items for upcoming deliveries following Part A if not loaded prior. Leave the vehicle keys inside the warehouse so the shop can pick the van up for service.",
      "Additional Tips: Always have a communication device ready, carry a map or GPS backup, schedule regular breaks for alertness, ensure all items are accounted for, and keep the vehicle clean and organized.",
    ]),
  }),
  Object.freeze({
    id: "safety",
    title: "Section 6 — Safety & Quality (Do-Not-Drive Criteria)",
    items: Object.freeze([
      "Do not drive a vehicle—and notify the Warehouse Manager immediately—if any of the following safety-critical defects are found during inspection or on a route:",
      ...SAFETY_CRITICAL_DEFECTS,
      OUT_OF_SERVICE_RULE,
    ]),
  }),
  Object.freeze({
    id: "exceptions",
    title: "Section 7 — Exceptions, Breakdowns & Related SOPs",
    items: Object.freeze([
      "If a step cannot be completed as written, or if a vehicle fails any check, stop and contact the Warehouse Manager.",
      "Minor (non-safety) defects: Note the issue on the Daily Vehicle Inspection Sign-Off Sheet and send details (with photos if helpful) to the Warehouse Manager by text or email before or at the end of the shift so service can be scheduled.",
      "Safety-critical defects: Do not drive the vehicle. Call or text the Warehouse Manager immediately with photos and details and wait for instructions or a backup vehicle.",
      "Roadside breakdowns: Pull safely off the road, set out warning triangles if needed, and call the Warehouse Manager immediately. Company vehicle insurance does not include roadside assistance; the Warehouse Manager will arrange towing or service with Premier Auto (near Lubbock) or a local shop (for hub vans), per LM-013.",
      "Related Documents: LM-010 (FSM: Schedules, Service Appointments and Fixes), LM-003 (Route Order Picking and Packing), LM-013 (Fleet Vehicles: Fuel, Records, Service, Registrations and Tolls), LS-002 (Incident and Accident Reporting).",
    ]),
  }),
]);

// Fixed user-facing error messages keyed on error codes (never show raw server messages).
export const VEHICLE_CHECKLIST_ERRORS = Object.freeze({
  OFFLINE:
    "You appear to be offline. Your inspection draft is saved on this device and can be submitted when you are back online.",
  VEHICLE_NOT_ASSIGNED:
    "This vehicle is no longer assigned to your account. Refresh to load your current vehicle.",
  INSPECTION_ALREADY_SUBMITTED:
    "This inspection has already been submitted for today.",
  IDEMPOTENCY_CONFLICT:
    "A different submission was already recorded with this ID. Refresh to check today's status.",
  STORAGE_NOT_CONFIGURED:
    "Photo storage is not configured on the server yet. Try again later or contact your Warehouse Manager.",
  NOT_AVAILABLE:
    "Daily vehicle inspections are not available on this server yet. Your draft is saved locally.",
  FORBIDDEN:
    "You do not have permission to submit a vehicle inspection for this vehicle.",
  VALIDATION:
    "Check your mileage, group selections, fail notes, and sign-off name, then try again.",
  PHOTO_UPLOAD_FAILED:
    "Could not upload a defect photo right now. Your draft is saved locally—please try again when connected.",
  PHOTO_LIMIT:
    "You can attach up to 5 photos per failed group.",
  CAMERA_PERMISSION:
    "Camera permission is required to take a defect photo.",
  CAMERA_FAILED:
    "Could not capture the photo. Please try again.",
  LOAD_FAILED:
    "Could not load today's vehicle inspection status. Showing any saved local data.",
  GENERIC:
    "Could not submit the vehicle inspection right now. Your draft is saved locally—please try again.",
});
