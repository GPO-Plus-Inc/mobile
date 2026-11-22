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

  it("gives dispatchers and admins office tabs, with scanner still behind dsd", () => {
    const dispatcher = getVisibleStaffTabs({ role: "office dispatcher" });
    expect(dispatcher).toMatchObject({
      home: true,
      jobs: true,
      photos: true,
      sales: false,
      settings: true,
      scanner: false,
      schedule: false,
    });
    const admin = getVisibleStaffTabs({ role: "admin", dsdEnabled: true });
    expect(admin.scanner).toBe(true);
    expect(admin.sales).toBe(false);
    expect(admin.schedule).toBe(false);
  });

  it("uses a safe tab set for an unknown staff role", () => {
    const tabs = getVisibleStaffTabs({ role: "field supervisor" });
    expect(tabs).toMatchObject({
      home: true,
      jobs: true,
      settings: true,
      photos: false,
      sales: false,
      scanner: false,
      schedule: false,
    });
    expect(isStaffRole("field supervisor")).toBe(true);
  });
});
