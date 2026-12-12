// Dispatch Manager / Billing Manager (Bryan, Dec 1): exact-name allowlist entries, each with its own
// action matrix derived from the API's server-side authorization. Unknown roles stay locked out.
import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { isStaffRole, normalizeRole, getVisibleStaffTabs } from "../src/utils/staffAccess";
import { CAPABILITY_KEYS, ROLE_CAPABILITIES, getRoleCapabilities, can } from "../src/utils/roleCapabilities";
import { PhotoSection } from "../src/components/JobDetail/PhotoSection";
import { SignatureSection } from "../src/components/JobDetail/SignatureSection";
import { ChecklistSection } from "../src/components/JobDetail/ChecklistSection";

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));

const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

describe("exact-name allowlist", () => {
  test("'Dispatch Manager' and 'Billing Manager' are staff (exact, after trimming ASCII whitespace)", () => {
    for (const r of ["Dispatch Manager", "Billing Manager", " Dispatch Manager", "Billing Manager\n", "\tBilling Manager  "]) {
      expect(isStaffRole(r)).toBe(true);
    }
    expect(isStaffRole({ name: "Dispatch Manager" })).toBe(true);
    expect(normalizeRole("Dispatch Manager")).toBe("dispatchManager");
    expect(normalizeRole("Billing Manager")).toBe("billingManager");
  });

  const LOOKALIKES = [
    "dispatch manager", "DISPATCH MANAGER", "Dispatch manager", "dispatch Manager",
    "Dispatch  Manager", "Dispatch   Manager", "Dispatch\tManager", "Dispatch_Manager", "Dispatch-Manager",
    "Dispatch Manager2", "Dispatch Manager 2", "Dispatch Managers", "Dispatch", "Manager", "DispatchManager",
    "Dispatch Manager, Billing Manager", "Dispatch Manager;Admin", "Sr Dispatch Manager",
    "Dispatch\u00A0Manager", "Dispatch Manager\u00A0", "\u00A0Dispatch Manager",
    "Dispatch\u200BManager", "Dispatch Manager\u200B", "\u200BDispatch Manager", "\uFEFFDispatch Manager",
    "D\u0456spatch Manager", "Dispatch M\u0430nager", "Dispatch Manager\u2028",
    "billing manager", "BILLING MANAGER", "Billing  Manager", "Billing Manager2", "Billing Mgr", "Billing", "BillingManager",
    "Billing\u00A0Manager", "Billing Manager\u00A0", "Billing\u200BManager", "Billing Manager\u200B", "B\u0456lling Manager",
    "Billing Manag\u0435r", "Billing Manager\u0000", "Billing_Manager", "Billing-Manager",
  ];
  test.each(LOOKALIKES)("look-alike %j stays locked out", (r) => {
    expect(isStaffRole(r)).toBe(false);
    expect(getRoleCapabilities(r)).toEqual(Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, false])));
    expect(Object.values(getVisibleStaffTabs({ role: r })).some(Boolean)).toBe(false);
    expect(["dispatchManager", "billingManager"]).not.toContain(normalizeRole(r));
  });

  test("other seeded/unknown roles remain locked out", () => {
    for (const r of ["Warehouse Lead", "Customer", "Inactive", "", null, undefined, 42, [], {}]) {
      expect(isStaffRole(r)).toBe(false);
    }
  });

  test("roles that were already allowed are unchanged", () => {
    for (const r of ["Technician", "technician", "DSD Driver", "dsd_driver", "Admin", "Sales Manager"]) {
      expect(isStaffRole(r)).toBe(true);
    }
  });
  test("legacy Office Dispatcher spellings are not API roles: locked out, never mapped to Dispatch Manager", () => {
    for (const r of ["Office Dispatcher", "office dispatcher", "office_dispatcher", "office-dispatcher", "Dispatcher", "dispatcher"]) {
      expect(isStaffRole(r)).toBe(false);
      expect(normalizeRole(r)).not.toBe("dispatchManager");
      expect(getRoleCapabilities(r)).toEqual(Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, false])));
    }
  });
});

describe("role matrix (tabs and actions)", () => {
  const ALL = Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, true]));
  const NONE = Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, false]));
  const tabsOf = (role) => Object.entries(getVisibleStaffTabs({ role, dsdEnabled: true })).filter(([, v]) => v).map(([k]) => k).sort();

  // Final rules (Bryan, Dec 4): only Dispatch Manager lists every company job; only Dispatch Manager and
  // Admin may Start unassigned jobs. Technicians / DSD keep assignee-only (no unassigned start, no company list).
  // Item 80: they may email the report (job.update.assigned) but only to the customer on file, never to a typed address.
  const FIELD_CAPS = { ...ALL, listCompanyJobs: false, startUnassignedJobs: false, sendDocumentCustomAddress: false };
  test("Technician: field actions, clock and GPS", () => {
    expect(getRoleCapabilities("Technician")).toEqual(FIELD_CAPS);
    expect(tabsOf("Technician")).toEqual(["home", "jobs", "photos", "settings"]);
  });
  test("DSD Driver: field actions, clock and GPS, plus Scanner when the dsd flag is on", () => {
    expect(getRoleCapabilities("DSD Driver")).toEqual(FIELD_CAPS);
    expect(tabsOf("DSD Driver")).toEqual(["home", "jobs", "photos", "scanner", "settings"]);
  });
  test("Dispatch Manager: sees ALL company jobs read-only; the only action is Start on unassigned jobs", () => {
    expect(getRoleCapabilities("Dispatch Manager")).toEqual({ ...NONE, viewJobs: true, viewLineItems: true, listCompanyJobs: true, startUnassignedJobs: true, sendDocument: true, sendDocumentCustomAddress: true }); // item 80 (Dec 12): Dispatch may email the service report (office scope); Dec 8: Bryan, "Yes, Dispatch and Billing should see line-item prices too." (read-only)
    expect(tabsOf("Dispatch Manager")).toEqual(["home", "jobs", "settings"]);
  });
  test("Admin keeps everything it had, plus Start on unassigned jobs; its list stays assigned-only", () => {
    expect(getRoleCapabilities("Admin")).toEqual({ ...ALL, listCompanyJobs: false });
  });
  test("Billing Manager: assigned-only list, view-only; no job writes, photos, signature, notes, notify, clock-in or GPS", () => {
    expect(getRoleCapabilities("Billing Manager")).toEqual({ ...NONE, viewJobs: true, viewLineItems: true, sendDocument: true }); // QA F-1 (#48 r3, Bryan Dec 12 8:38): email the report, customer on file only; Dec 8: Bryan, "Yes, Dispatch and Billing should see line-item prices too." (read-only)
    expect(tabsOf("Billing Manager")).toEqual(["home", "jobs", "settings"]);
  });
  test("each role has its own matrix entry, and unknown roles get none", () => {
    expect(ROLE_CAPABILITIES.dispatchManager).not.toBe(ROLE_CAPABILITIES.billingManager);
    expect(can("Dispatch Manager", "clockInOut")).toBe(false);
    expect(can("Billing Manager", "gpsTracking")).toBe(false);
    expect(can("Technician", "completeJob")).toBe(true);
    expect(getRoleCapabilities("nobody")).toEqual(NONE);
  });
  test("Sales never ships, schedule never ships, even with matching permission strings", () => {
    const v = getVisibleStaffTabs({ role: "Dispatch Manager", permissions: ["sales.view", "schedule.view"] });
    expect(v.schedule).toBe(false);
    expect(v.sales).toBe(false);
  });
});

// Server-side authorization copied (read-only) from the API: config/rolePermissions.js (seed role
// map) and config/routePermissions.js (route -> any-of keys), API tree 36f7d674 + api/mobile-v1-routes
// d52eba7. A capability may be ON only if the role's keys satisfy the route's any-of list.
const SEED = {
  technician: ["job.view.assigned", "job.update.assigned", "attendance.clock", "tracking.report"],
  "dsd driver": ["job.view.assigned", "job.update.assigned", "inventory.view.scoped", "stock.load", "stock.deliver", "stock.return", "attendance.clock", "tracking.report"],
  dispatchManager: ["job.view", "job.create", "job.assign", "job.update", "account.view", "client.view", "inventory.view", "web.access"],
  admin: ["job.view", "job.update", "attendance.clock", "tracking.report"],
  billingManager: ["invoice.view", "invoice.create", "invoice.update", "account.view", "job.view", "estimate.view", "web.access"],
};
const ROUTE_KEYS = {
  viewJobs: ["job.view", "job.view.assigned"],
  startPauseJob: ["job.update", "job.update.assigned"],
  completeJob: ["job.update", "job.update.assigned"],
  editChecklist: ["job.update", "job.update.assigned"],
  uploadPhotos: ["job.update", "job.update.assigned"],
  captureSignature: ["job.update", "job.update.assigned"],
  addNotes: ["job.update", "job.update.assigned"],
  viewLineItems: ["job.view", "job.view.assigned"],
  editLineItems: ["job.update", "job.update.assigned"],
  notifyOnWay: ["job.update", "job.update.assigned"],
  sendDocument: ["job.update", "job.update.assigned", "job.view"], // routePermissions.js:196 (job.view since API #105: Sales/Billing, customer on file only)
  sendDocumentCustomAddress: ["job.update"], // full key only: assigned-only callers get 403 RECIPIENT_OVERRIDE_NOT_ALLOWED
  listCompanyJobs: ["job.view"], // full key only: assigned-only roles may not list company jobs
  startUnassignedJobs: ["job.update"], // full key only: an unassigned job is outside .assigned scope
  clockInOut: ["attendance.clock"],
  gpsTracking: ["tracking.report"],
};

describe("the app never offers an action the API would reject (seed permissions)", () => {
  test("every capability key has a route rule", () => {
    expect(Object.keys(ROUTE_KEYS).sort()).toEqual([...CAPABILITY_KEYS].sort());
  });
  for (const [role, keys] of Object.entries(SEED)) {
    test(`${role}: every ON capability is allowed by its server keys`, () => {
      const caps = ROLE_CAPABILITIES[role];
      for (const cap of CAPABILITY_KEYS) {
        if (caps[cap]) expect(ROUTE_KEYS[cap].some((k) => keys.includes(k))).toBe(true);
      }
    });
  }
  test("Dispatch Manager has job.update on the server but offers only Start on unassigned jobs (final rule)", () => {
    expect(SEED.dispatchManager).toContain("job.update");
    expect(SEED.dispatchManager).not.toContain("attendance.clock");
    expect(SEED.dispatchManager).not.toContain("tracking.report");
    const on = Object.entries(ROLE_CAPABILITIES.dispatchManager).filter(([, v]) => v).map(([k]) => k).sort();
    expect(on).toEqual(["listCompanyJobs", "sendDocument", "sendDocumentCustomAddress", "startUnassignedJobs", "viewJobs", "viewLineItems"]); // Dec 8: Bryan, "Yes, Dispatch and Billing should see line-item prices too." (read-only)
    expect(ROLE_CAPABILITIES.dispatchManager.startPauseJob).toBe(false);
  });
  test("Billing Manager has no job.update, attendance.clock or tracking.report on the server", () => {
    for (const k of ["job.update", "job.update.assigned", "attendance.clock", "tracking.report"]) expect(SEED.billingManager).not.toContain(k);
  });
  test("Sales and Billing Manager send to the customer on file only (job.view since API #105; a to override is 403)", () => {
    expect(ROUTE_KEYS.sendDocument).toContain("job.view");
    expect(SEED.billingManager).toContain("job.view");
    for (const r of ["Sales Manager", "Billing Manager"]) {
      expect(getRoleCapabilities(r).sendDocument).toBe(true);
      expect(getRoleCapabilities(r).sendDocumentCustomAddress).toBe(false);
    }
  });
});

describe("view-only UI", () => {
  const press = (root, id) => root.findAll((n) => n.props?.testID === id);
  test("PhotoSection and SignatureSection hide capture controls when the role cannot upload", () => {
    let t;
    act(() => { t = renderer.create(<PhotoSection beforePhotos={[]} afterPhotos={[]} takePicture={jest.fn()} uploadingPhoto={false} canCapture={false} />); });
    expect(press(t.root, "photo-capture")).toHaveLength(0);
    act(() => { t.update(<PhotoSection beforePhotos={[]} afterPhotos={[]} takePicture={jest.fn()} uploadingPhoto={false} canCapture />); });
    expect(press(t.root, "photo-capture").length).toBeGreaterThan(0);
    act(() => { t.update(<SignatureSection signatures={[]} onGetSignature={jest.fn()} canCapture={false} />); });
    expect(press(t.root, "signature-capture")).toHaveLength(0);
    act(() => { t.update(<SignatureSection signatures={[]} onGetSignature={jest.fn()} />); });
    expect(press(t.root, "signature-capture").length).toBeGreaterThan(0);
    act(() => t.unmount());
  });
  test("ChecklistSection never calls onToggleItem when read-only", () => {
    const onToggle = jest.fn();
    let t;
    const checklist = { items: [{ id: "i1", title: "Wipe down", completed: false, is_completed: false }] };
    act(() => { t = renderer.create(<ChecklistSection checklist={checklist} onToggleItem={onToggle} readOnly />); });
    const row = t.root.findAll((n) => typeof n.props?.onPress === "function")[0];
    act(() => { row.props.onPress(); });
    expect(onToggle).not.toHaveBeenCalled();
    act(() => { t.update(<ChecklistSection checklist={checklist} onToggleItem={onToggle} />); });
    act(() => { t.root.findAll((n) => typeof n.props?.onPress === "function")[0].props.onPress(); });
    expect(onToggle).toHaveBeenCalledTimes(1); // arg is the row index (main) or the item id (#23)
    act(() => t.unmount());
  });
  test("job detail, home, tabs layout and settings are wired to the matrix", () => {
    const job = read("src/app/(tabs)/job/[id].jsx");
    expect(job).toMatch(/caps\.completeJob/);
    expect(job).toMatch(/canStartJob\(\{ role: me\?\.role, job, userId: me\?\.id \}\)/);
    expect(job).toMatch(/isUnassignedJob\(job\)/);
    expect(job).toMatch(/canCapture=\{caps\.uploadPhotos\}/);
    expect(job).toMatch(/canCapture=\{caps\.captureSignature\}/);
    expect(job).toMatch(/readOnly=\{!caps\.editChecklist\}/);
    expect(job).toMatch(/caps\.editLineItems \|\| caps\.viewLineItems/);
    expect(job).toMatch(/readOnly=\{!caps\.editLineItems\}/);
    expect(job).toMatch(/caps\.notifyOnWay && notifyOnWayEnabled\(\)/);
    expect(job).toMatch(/enabled: caps\.clockInOut/);
    const layout = read("src/app/(tabs)/_layout.jsx");
    expect(layout).toMatch(/useLocationTracking\(null, isClockedIn && caps\.gpsTracking\)/);
    expect(layout).toMatch(/enabled: isAuthenticated && isStaffRole\(user\?\.role\) && caps\.clockInOut/);
    const home = read("src/app/(tabs)/home.jsx");
    expect(home).toMatch(/useWorkStatus\(\{ enabled: caps\.clockInOut \}\)/);
    expect(home).toMatch(/caps\.clockInOut \?/);
    expect(read("src/app/(tabs)/settings.jsx")).toMatch(/caps\.gpsTracking && \(/);
    expect(read("src/hooks/useWorkStatus.js")).toMatch(/enabled,/);
  });
});
