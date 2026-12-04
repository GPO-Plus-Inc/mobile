import {
  normalizeRole,
  isStaffRole,
  isCustomerRole,
  getVisibleStaffTabs,
  getDefaultStaffHref,
  getTabHrefOption,
} from "../src/utils/staffAccess";

describe("normalizeRole and staff vs customer", () => {
  it("normalizes role aliases from /v1/me", () => {
    expect(normalizeRole("Technician")).toBe("technician");
    expect(normalizeRole("DSD_Driver")).toBe("dsd driver");
    expect(normalizeRole({ name: "Sales Manager" })).toBe("sales manager");
    expect(normalizeRole("Office-Dispatcher")).toBe("office dispatcher");
    expect(normalizeRole("Admin")).toBe("admin");
  });

  it("treats customer as not staff", () => {
    expect(isCustomerRole("customer")).toBe(true);
    expect(isStaffRole("customer")).toBe(false);
    expect(isStaffRole("Technician")).toBe(true);
    expect(isStaffRole(null)).toBe(false);
  });
});

describe("getVisibleStaffTabs", () => {
  it("hides every tab when signed out or not a staff role", () => {
    expect(getVisibleStaffTabs({}).home).toBe(false);
    expect(getVisibleStaffTabs({ role: "customer" }).jobs).toBe(false);
    expect(Object.values(getVisibleStaffTabs({ role: "customer" })).every((v) => v === false)).toBe(true);
  });

  it("shows technician tabs and keeps Schedule off", () => {
    const tabs = getVisibleStaffTabs({ role: "technician" });
    expect(tabs).toMatchObject({
      home: true,
      jobs: true,
      photos: true,
      settings: true,
      sales: false,
      scanner: false,
      schedule: false,
    });
    expect(getTabHrefOption(tabs, "schedule")).toBeNull();
    expect(getTabHrefOption(tabs, "home")).toBeUndefined();
    expect(getDefaultStaffHref(tabs)).toBe("/(tabs)/home");
  });

  it("keeps Schedule hidden even if a schedule permission is present", () => {
    const tabs = getVisibleStaffTabs({
      role: "admin",
      permissions: ["schedule.read", "schedule.write"],
      dsdEnabled: true,
    });
    expect(tabs.schedule).toBe(false);
  });

  it("hides DSD/Scanner unless useFeatureFlag('dsd') would be on", () => {
    const driverOff = getVisibleStaffTabs({ role: "dsd driver", dsdEnabled: false });
    expect(driverOff.scanner).toBe(false);
    const driverOn = getVisibleStaffTabs({ role: "dsd driver", dsdEnabled: true });
    expect(driverOn.scanner).toBe(true);
    expect(driverOn.schedule).toBe(false);
  });

  it("shows scanner for a technician only when dsd is on and a dsd permission is granted", () => {
    const withoutPerm = getVisibleStaffTabs({
      role: "technician",
      dsdEnabled: true,
    });
    expect(withoutPerm.scanner).toBe(false);
    const withPerm = getVisibleStaffTabs({
      role: "technician",
      permissions: ["dsd.load"],
      dsdEnabled: true,
    });
    expect(withPerm.scanner).toBe(true);
    const flagOff = getVisibleStaffTabs({
      role: "technician",
      permissions: ["dsd.load"],
      dsdEnabled: false,
    });
    expect(flagOff.scanner).toBe(false);
  });

  it("keeps Sales hidden: contract v1.2.6 has no /v1 routes for it (featureLocks)", () => {
    expect(getVisibleStaffTabs({ role: "sales manager" }).sales).toBe(false);
    expect(getVisibleStaffTabs({ role: "technician" }).sales).toBe(false);
    expect(
      getVisibleStaffTabs({ role: "technician", permissions: ["sales.write"] }).sales,
    ).toBe(false);
  });

  it("locks out the legacy dispatcher spellings (not an API role) and gives admins office tabs, with scanner still behind dsd", () => {
    for (const role of ["office dispatcher", "Office Dispatcher", "dispatcher", "office_dispatcher", "Office-Dispatcher"]) {
      const dispatcher = getVisibleStaffTabs({ role, dsdEnabled: true, permissions: ["photos.upload"] });
      expect(Object.values(dispatcher).every((v) => v === false)).toBe(true);
      expect(isStaffRole(role)).toBe(false);
    }
    const admin = getVisibleStaffTabs({ role: "admin", dsdEnabled: true });
    expect(admin.scanner).toBe(true);
    expect(admin.sales).toBe(false);
    expect(admin.schedule).toBe(false);
  });

  it("fails closed for an unknown staff role: no tabs, not staff (#5 / F8)", () => {
    const tabs = getVisibleStaffTabs({ role: "field supervisor", permissions: ["sales.read", "photos.read", "dsd.load"], dsdEnabled: true });
    expect(Object.values(tabs).every((v) => v === false)).toBe(true);
    expect(isStaffRole("field supervisor")).toBe(false);
    expect(getDefaultStaffHref(tabs)).toBe("/sign-in-required");
  });
});

describe("role UI gate fails closed (#5 / F8)", () => {
  const allHidden = (tabs) => Object.values(tabs).every((v) => v === false);
  const BAD = [
    "Inactive", "pending", "disabled", "unknown", "Manager", "staff", "user", "guest", "root", "superadmin",
    "administrator2", "technician2", "constructor", "__proto__", "toString", "hasOwnProperty",
    " ", "", null, undefined, 0, 7, true, false, [], ["admin"], {}, { name: "Inactive" }, { name: "" }, { role: null },
  ];
  test.each(BAD.map((r) => [JSON.stringify(r) ?? String(r), r]))(
    "role %s is not staff and shows no tabs, even with every permission and dsd on",
    (_label, role) => {
      expect(isStaffRole(role)).toBe(false);
      const tabs = getVisibleStaffTabs({ role, permissions: ["sales", "photos", "dsd", "scanner", "schedule", "admin"], dsdEnabled: true });
      expect(allHidden(tabs)).toBe(true);
      expect(getDefaultStaffHref(tabs)).toBe("/sign-in-required");
    }
  );
  test("missing args show nothing", () => {
    expect(allHidden(getVisibleStaffTabs())).toBe(true);
    expect(allHidden(getVisibleStaffTabs({ permissions: ["sales"], dsdEnabled: true }))).toBe(true);
  });
  test("normalizeRole never returns a non-string for prototype keys", () => {
    for (const k of ["constructor", "__proto__", "toString"]) expect(typeof normalizeRole(k)).toBe("string");
  });
  test("every known role and alias stays staff, and Schedule stays off", () => {
    const known = ["Technician", "tech", "DSD Driver", "dsd", "dsd-driver", "dsd_driver", "Sales Manager", "sales",
      "Admin", "administrator", " Admin ", { name: "Admin" }];
    for (const role of known) {
      expect(isStaffRole(role)).toBe(true);
      const t = getVisibleStaffTabs({ role, dsdEnabled: true, permissions: ["schedule.read"] });
      expect(t.home && t.jobs && t.settings).toBe(true);
      expect(t.schedule).toBe(false);
    }
  });
  test("customer is still not staff", () => {
    expect(isStaffRole("Customer")).toBe(false);
    expect(allHidden(getVisibleStaffTabs({ role: "Customer" }))).toBe(true);
  });
});
