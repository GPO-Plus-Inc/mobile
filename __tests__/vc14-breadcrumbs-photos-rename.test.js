// vc14 (Android versionCode 14 updates, on top of the Blend re-skin b2c34b75):
//  item 1: PRISM+ mark stays on the dark headers and login header.
//  item 2: the individual Job screen top bar never shows the route name "job/[id]" ("Job[id]").
//  item 3: the Photos tab is the read-only gallery (Web Admin design/metadata), technician-scoped client side.
//  item 4: the app name is "PRISM+"; android.package stays ai.prismplus.technician.
import React from "react";
import fs from "fs";
import path from "path";
import renderer, { act } from "react-test-renderer";

jest.setTimeout(30000);
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("expo-image", () => ({ Image: (props) => require("react").createElement("Image", props) }));
jest.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 16, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }) => children,
  SafeAreaView: ({ children }) => children,
}));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ id: "job-1" }),
  usePathname: () => "/job/job-1",
  Redirect: () => null,
  Link: ({ children }) => children,
}));
jest.mock("lucide-react-native", () => {
  const R = require("react");
  return new Proxy({}, { get: () => () => R.createElement("Icon") });
});

// Fake /v1 transport behind the REAL createV1Api.
const mockState = { requests: [], photosStatus: 200, photos: [], pages: null, filters: null, job: null, throwNetwork: false };
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const request = async (p, init) => {
    const full = String(p);
    mockState.requests.push([full, (init && init.method) || "GET"]);
    const [pathname, qs] = full.split("?");
    let status = 200;
    let body = {};
    if (pathname === "/v1/photos/filters") {
      body = { success: true, filters: mockState.filters || { drivers: [], customers: [], locations: [], purposes: [], sources: [] } };
    } else if (pathname === "/v1/photos") {
      if (mockState.throwNetwork) throw new Error("Network request failed: internal detail");
      status = mockState.photosStatus;
      if (status !== 200) body = { success: false, error: { code: "X", message: "RAW SERVER MESSAGE job.view required" } };
      else {
        const cursor = new URLSearchParams(qs || "").get("cursor");
        const pages = mockState.pages;
        if (pages) body = cursor ? pages[1] : pages[0];
        else body = { success: true, photos: mockState.photos, pagination: { limit: 48, total: mockState.photos.length, has_more: false, next_cursor: null } };
      }
    } else if (pathname === "/v1/me") {
      body = { id: "u1", role: "Technician" };
    } else if (pathname === "/v1/jobs/job-1") {
      body = mockState.job || { id: "job-1", status: "pending", title: "Fix unit" };
    } else body = { items: [], data: [], total: 0 };
    const text = JSON.stringify(body);
    return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => JSON.parse(text), headers: { get: () => null } };
  };
  return { ...actual, v1: actual.createV1Api(request) };
});

import * as ImagePicker from "expo-image-picker";
const gallery = require("../src/utils/photosGallery");
const crumb = require("../src/utils/jobBreadcrumb");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const byTestId = (tree, id) => tree.root.findAll((n) => n.props?.testID === id && typeof n.type === "string");
const textOf = (node) =>
  node.findAll((c) => typeof c.type === "string").flatMap((c) => React.Children.toArray(c.props.children).filter((x) => typeof x === "string" || typeof x === "number")).join("");
const allText = (tree) =>
  tree.root.findAll((n) => typeof n.type === "string").flatMap((n) => React.Children.toArray(n.props.children).filter((c) => typeof c === "string")).join(" | ");
const flat = (style) => (!style ? {} : Array.isArray(style) ? Object.assign({}, ...style.map(flat)) : style);
const pressable = (tree, id) => tree.root.findAll((n) => n.props?.testID === id && typeof n.props.onPress === "function" && typeof n.type !== "string")[0];
const tick = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

function signIn(role) {
  const { useAuthStore } = require("../src/utils/auth/store");
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1", role, organizationId: "o1" } });
}

const PHOTO = (id, extra = {}) => ({
  id,
  url: "https://cdn.example.invalid/" + id + ".jpg",
  thumbnail_url: "https://cdn.example.invalid/" + id + "-t.jpg",
  purpose: "before",
  source: "prism",
  captured_at: "2026-12-18T20:51:00.000Z",
  uploaded_at: "2026-12-18T20:52:00.000Z",
  caption: "Front of unit",
  tags: ["hvac"],
  gps: { lat: 36.1, lng: -115.2 },
  job: { id: "j1", job_number: "WO-1234", title: "Quarterly service", status: "completed" },
  customer: { id: "a1", name: "Acme Corp" },
  location: { id: "l1", name: "Acme HQ", address: "1 Main St" },
  driver: { id: "u1", name: "Pat Tech" },
  ...extra,
});

async function renderPhotos() {
  const Screen = require("../src/app/(tabs)/photos").default;
  let tree;
  await act(async () => {
    tree = renderer.create(React.createElement(Screen));
  });
  await tick(20);
  return tree;
}

beforeEach(() => {
  mockState.requests.length = 0;
  mockState.photosStatus = 200;
  mockState.photos = [];
  mockState.pages = null;
  mockState.filters = {
    drivers: [{ id: "d1", name: "Dana Driver" }],
    customers: [{ id: "a1", name: "Acme Corp" }],
    locations: [{ id: "l1", name: "Acme HQ", address: "1 Main St", account_id: "a1" }],
    purposes: ["before", "after"],
    sources: ["prism"],
  };
  mockState.throwNetwork = false;
  crumb.resetJobBreadcrumb();
  signIn("Technician");
});

describe("item 2: individual Job screen breadcrumb", () => {
  test("label helper: job number, else title, else 'Job'; never a route pattern or raw id", () => {
    expect(crumb.jobBreadcrumbLabel(null)).toBe("Job");
    expect(crumb.jobBreadcrumbLabel({})).toBe("Job");
    expect(crumb.jobBreadcrumbLabel({ title: "Fix unit" })).toBe("Fix unit");
    expect(crumb.jobBreadcrumbLabel({ zoho_wo_number: "WO-77", title: "Fix unit" })).toBe("Job #WO-77");
    expect(crumb.jobBreadcrumbLabel({ job_number: "#88" })).toBe("Job #88");
    expect(crumb.jobBreadcrumbLabel({ title: "job/[id]" })).toBe("Job");
    expect(crumb.jobBreadcrumbLabel({ title: "Job[id]" })).toBe("Job");
    expect(crumb.jobBreadcrumbLabel({ id: "65f0c0ffee0000000000abcd" })).toBe("Job");
  });

  test("tabs layout: job/[id] has title 'Job' and its own header title, never the route name", () => {
    const layout = read("src/app/(tabs)/_layout.jsx");
    const block = layout.slice(layout.indexOf('name="job/[id]"'));
    const opts = block.slice(0, block.indexOf("</Tabs.Screen>"));
    expect(opts).toMatch(/title: "Job"/);
    expect(opts).toMatch(/headerTitle: \(\) => <JobBreadcrumbTitle \/>/);
    expect(layout).not.toMatch(/Job\[id\]/);
  });

  test("header title renders 'Job' while loading, then the job title; never 'Job[id]' / 'job/[id]'", async () => {
    const Title = require("../src/app/(tabs)/_layout.jsx").JobBreadcrumbTitle;
    expect(typeof Title).toBe("function");
    let t;
    await act(async () => {
      t = renderer.create(React.createElement(Title, { children: "job/[id]" }));
    });
    expect(textOf(byTestId(t, "job-breadcrumb-label")[0])).toBe("Job");
    expect(allText(t)).not.toMatch(/\[id\]/);
    expect(byTestId(t, "prism-brand-mark").length).toBeGreaterThan(0);
    await act(async () => crumb.setJobBreadcrumb(crumb.jobBreadcrumbLabel({ title: "Quarterly service" })));
    expect(textOf(byTestId(t, "job-breadcrumb-label")[0])).toBe("Quarterly service");
    await act(async () => crumb.setJobBreadcrumb("job/[id]"));
    expect(textOf(byTestId(t, "job-breadcrumb-label")[0])).toBe("Job");
    await act(async () => t.unmount());
  });

  test("job screen publishes the loaded job's label and resets to 'Job' on leaving", async () => {
    const Screen = require("../src/app/(tabs)/job/[id]").default;
    const QC = require("@tanstack/react-query");
    const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    mockState.job = { id: "job-1", status: "pending", title: "Quarterly service", assignee_ids: ["u1"] };
    expect(crumb.getJobBreadcrumb()).toBe("Job");
    let tree;
    await act(async () => {
      tree = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen)));
    });
    await tick(30);
    expect(crumb.getJobBreadcrumb()).toBe("Quarterly service");
    await act(async () => tree.unmount());
    expect(crumb.getJobBreadcrumb()).toBe("Job");
    client.clear();
  });
});

describe("item 3: Photos tab gallery", () => {
  test("query builder matches the API contract and omits blanks; driverId only when allowed", () => {
    expect(gallery.buildPhotosQuery({})).toEqual({});
    expect(gallery.buildPhotosQuery({ q: " acme ", from: "2026-12-01", to: "bad", purpose: "before", driverId: "d1" })).toEqual({ q: "acme", from: "2026-12-01", purpose: "before" });
    expect(gallery.buildPhotosQuery({ driverId: "d1" }, { allowDriverFilter: true })).toEqual({ driverId: "d1" });
    expect(gallery.buildPhotosQuery({}, { cursor: "abc" })).toEqual({ cursor: "abc" });
    const v1src = read("src/api/v1.js");
    expect(v1src).toContain('listPhotos: (params = {}) => call(');
    expect(v1src).toContain('/v1/photos');
    expect(v1src).toContain('getPhotoFilters: () => call("/v1/photos/filters")');
  });

  test("loads GET /v1/photos and GET /v1/photos/filters and shows Web Admin metadata", async () => {
    mockState.photos = [PHOTO("p1"), PHOTO("p2", { purpose: "after", location: null })];
    const tree = await renderPhotos();
    const paths = mockState.requests.map(([p]) => p);
    expect(paths).toContain("/v1/photos");
    expect(paths).toContain("/v1/photos/filters");
    expect(byTestId(tree, "photos-gallery").length).toBe(1);
    expect(byTestId(tree, "photo-card-p1").length).toBe(1);
    expect(byTestId(tree, "photo-thumb-img").length).toBe(2);
    const t = allText(tree);
    expect(textOf(byTestId(tree, "photos-count")[0])).toBe("Showing 2 of 2 photos");
    expect(byTestId(tree, "photos-date-group").length).toBe(1);
    expect(textOf(byTestId(tree, "photo-place")[0])).toBe("Acme HQ");
    expect(t).toContain("Acme Corp");
    expect(t).toContain("Pat Tech");
    expect(t).toContain("#WO-1234");
    expect(t).toContain("Before");
    expect(t).toContain("After");
    expect(t).toContain("Front of unit");
    expect(textOf(byTestId(tree, "photo-time")[0])).toMatch(/\d{1,2}:\d{2} (AM|PM)/);
    expect(t).not.toContain("Coming soon");
    await act(async () => tree.unmount());
  });

  test("Technician and DSD Driver: no Driver / Technician filter, and driverId is never sent", async () => {
    for (const role of ["Technician", "DSD Driver"]) {
      signIn(role);
      const tree = await renderPhotos();
      await act(async () => pressable(tree, "photos-filters-toggle").props.onPress());
      expect(byTestId(tree, "photos-filters").length).toBe(1);
      expect(byTestId(tree, "photos-driver").length).toBe(0);
      expect(byTestId(tree, "photos-customer").length).toBe(1);
      expect(byTestId(tree, "photos-purpose").length).toBe(1);
      await act(async () => tree.unmount());
    }
    expect(gallery.canUseDriverPhotoFilter("Technician")).toBe(false);
    expect(gallery.canUseDriverPhotoFilter("dsd_driver")).toBe(false);
    expect(gallery.canUseDriverPhotoFilter("Admin")).toBe(true);
    expect(gallery.canUseDriverPhotoFilter(undefined)).toBe(false);
  });

  test("Admin sees the Driver / Technician filter", async () => {
    signIn("Admin");
    const tree = await renderPhotos();
    await act(async () => pressable(tree, "photos-filters-toggle").props.onPress());
    expect(byTestId(tree, "photos-driver").length).toBe(1);
    await act(async () => tree.unmount());
  });

  test("purpose filter sends purpose=before", async () => {
    mockState.photos = [PHOTO("p1")];
    const tree = await renderPhotos();
    await act(async () => pressable(tree, "photos-filters-toggle").props.onPress());
    await act(async () => pressable(tree, "photos-purpose").props.onPress());
    await act(async () => pressable(tree, "photos-purpose-option-before").props.onPress());
    await tick(20);
    expect(mockState.requests.map(([p]) => p)).toContain("/v1/photos?purpose=before");
    await act(async () => tree.unmount());
  });

  test("Load More follows the cursor and appends without duplicates", async () => {
    mockState.pages = [
      { success: true, photos: [PHOTO("p1")], pagination: { limit: 48, total: 2, has_more: true, next_cursor: "CUR1" } },
      { success: true, photos: [PHOTO("p1"), PHOTO("p2")], pagination: { limit: 48, total: 2, has_more: false, next_cursor: null } },
    ];
    const tree = await renderPhotos();
    expect(textOf(byTestId(tree, "photos-count")[0])).toBe("Showing 1 of 2 photos");
    await act(async () => pressable(tree, "photos-load-more").props.onPress());
    await tick(20);
    expect(mockState.requests.map(([p]) => p)).toContain("/v1/photos?cursor=CUR1");
    expect(byTestId(tree, "photo-card-p1").length).toBe(1);
    expect(byTestId(tree, "photo-card-p2").length).toBe(1);
    expect(byTestId(tree, "photos-load-more").length).toBe(0);
    await act(async () => tree.unmount());
  });

  test("pull-to-refresh reloads the feed", async () => {
    const tree = await renderPhotos();
    const before = mockState.requests.filter(([p]) => p === "/v1/photos").length;
    const rc = tree.root.findAll((n) => n.props && typeof n.props.onRefresh === "function" && n.props.refreshing !== undefined)[0];
    expect(rc).toBeTruthy();
    await act(async () => rc.props.onRefresh());
    await tick(20);
    expect(mockState.requests.filter(([p]) => p === "/v1/photos").length).toBe(before + 1);
    await act(async () => tree.unmount());
  });

  test.each([
    [403, gallery.PHOTOS_FORBIDDEN_COPY],
    [500, gallery.PHOTOS_LOAD_FAILED_COPY],
    [400, gallery.PHOTOS_BAD_FILTERS_COPY],
  ])("HTTP %s shows fixed copy, never the raw server message", async (status, copy) => {
    mockState.photosStatus = status;
    const tree = await renderPhotos();
    const t = textOf(byTestId(tree, "photos-error")[0]);
    expect(t).toContain(copy);
    expect(allText(tree)).not.toContain("RAW SERVER MESSAGE");
    expect(byTestId(tree, "photos-retry").length).toBe(1);
    await act(async () => tree.unmount());
  });

  test("network failure shows fixed copy", async () => {
    mockState.throwNetwork = true;
    const tree = await renderPhotos();
    expect(textOf(byTestId(tree, "photos-error")[0])).toContain(gallery.PHOTOS_LOAD_FAILED_COPY);
    expect(allText(tree)).not.toContain("internal detail");
    await act(async () => tree.unmount());
  });

  test("lightbox: full metadata, prev/next, pinned red #DC2626 Close above the safe area", async () => {
    mockState.photos = [PHOTO("p1"), PHOTO("p2", { purpose: "after" })];
    const tree = await renderPhotos();
    await act(async () => pressable(tree, "photo-card-p1").props.onPress());
    expect(byTestId(tree, "photo-lightbox").length).toBe(1);
    const close = tree.root.findAll((n) => n.props?.testID === "lightbox-close" && typeof n.type === "string")[0];
    const cs = flat(close.props.style);
    expect(cs.backgroundColor).toBe("#DC2626");
    expect(cs.position).toBe("absolute");
    expect(cs.top).toBeGreaterThanOrEqual(24);
    expect(cs.right).toBeGreaterThanOrEqual(0);
    expect(cs.width).toBeGreaterThanOrEqual(44);
    expect(cs.height).toBeGreaterThanOrEqual(44);
    expect(close.props.accessibilityLabel).toBe("Close photo");
    const t = allText(tree);
    expect(textOf(byTestId(tree, "lightbox-index")[0])).toBe("1 of 2");
    for (const id of ["lightbox-customer", "lightbox-location", "lightbox-gps", "lightbox-time", "lightbox-job", "lightbox-driver", "lightbox-caption", "lightbox-tags"]) {
      expect(byTestId(tree, id).length).toBe(1);
    }
    expect(t).toContain("36.100000, -115.200000");
    await act(async () => pressable(tree, "lightbox-next").props.onPress());
    expect(textOf(byTestId(tree, "lightbox-index")[0])).toBe("2 of 2");
    await act(async () => pressable(tree, "lightbox-prev-btn").props.onPress());
    expect(textOf(byTestId(tree, "lightbox-index")[0])).toBe("1 of 2");
    await act(async () => pressable(tree, "lightbox-close").props.onPress());
    expect(byTestId(tree, "photo-lightbox").length).toBe(0);
    await act(async () => tree.unmount());
  });

  test("MQA-25: read-only gallery, no library picker / camera / add-photo control", async () => {
    mockState.photos = [PHOTO("p1")];
    const tree = await renderPhotos();
    await act(async () => pressable(tree, "photo-card-p1").props.onPress());
    expect(allText(tree)).not.toMatch(/Choose from|Library|Camera Roll|Upload|Add photo|Take photo/i);
    for (const f of ["src/app/(tabs)/photos.jsx", "src/components/Photos/PhotosGallery.jsx", "src/components/Photos/PhotoLightbox.jsx"]) {
      expect(read(f)).not.toMatch(/expo-image-picker|launchImageLibraryAsync|launchCameraAsync|ImagePicker/);
    }
    const reqs = mockState.requests.map(([p, m]) => m + " " + p);
    expect(reqs.every((r) => r.startsWith("GET "))).toBe(true);
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test("photo URLs: https allowed, javascript/data/plain http rejected", () => {
    expect(gallery.safePhotoUrl("https://cdn.example.invalid/a.jpg")).toBe("https://cdn.example.invalid/a.jpg");
    expect(gallery.safePhotoUrl("javascript:alert(1)")).toBeNull();
    expect(gallery.safePhotoUrl("data:image/png;base64,AAAA")).toBeNull();
    expect(gallery.safePhotoUrl("http://evil.example/a.jpg")).toBeNull();
    expect(gallery.safePhotoUrl("//evil.example/a.jpg")).toBeNull();
  });
});

describe("item 4: app renamed to PRISM+", () => {
  test("app.json name is PRISM+ and android.package / slug are unchanged", () => {
    const app = JSON.parse(read("app.json")).expo;
    expect(app.name).toBe("PRISM+");
    expect(app.android.package).toBe("ai.prismplus.technician");
    expect(app.slug).toBe("prismplus-technician");
    const { BRAND } = require("../src/constants/brand");
    expect(BRAND.appName).toBe("PRISM+");
  });

  test("no generated android/ strings.xml is tracked (CNG project); name comes from app.json", () => {
    expect(fs.existsSync(path.join(ROOT, "android"))).toBe(false);
  });

  test("login header shows the PRISM+ mark without the 'Technician' subtitle; lockout copy says PRISM+", () => {
    const login = read("src/app/sign-in.jsx");
    expect(login).toMatch(/<BrandMark/);
    expect(login).not.toMatch(/>\s*Technician\s*</);
    expect(read("src/app/sign-in-required.jsx")).toContain("This account can't use PRISM+");
    expect(read("src/hooks/useLocationTracking.js")).toContain('notificationTitle: "PRISM+"');
  });

  test("no shipped config still says 'PRISM+ Technician' except OS permission strings", () => {
    const app = JSON.parse(read("app.json"));
    const offenders = [];
    const walk = (o, p) => {
      if (typeof o === "string") {
        if (o.includes("PRISM+ Technician")) offenders.push(p);
      } else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) walk(v, p + "." + k);
    };
    walk(app, "app");
    // OS permission prompts keep their approved wording (flagged for QA & Security).
    expect(offenders.length).toBeGreaterThan(0);
    expect(offenders.every((p) => /UsageDescription|Permission/.test(p))).toBe(true);
    for (const f of ["src/constants/brand.js", "src/hooks/useLocationTracking.js", "src/utils/notificationPermission.js", "src/app/sign-in.jsx"]) {
      expect(read(f)).not.toContain("PRISM+ Technician");
    }
  });
});

describe("item 1: Blend brand and PRISM+ mark intact", () => {
  test("Blend tokens unchanged", () => {
    const { BLEND } = require("../src/constants/brand");
    expect(BLEND.header).toBe("#1F2937");
    expect(BLEND.markPlus).toBe("#DC2626");
    expect(BLEND.primary).toBe("#287A71");
    expect(BLEND.teal).toBe("#38A69A");
  });

  // vc15: job header no longer repeats the mark; the top tab header (breadcrumb title) carries it once.
  test("dark tab header and login header carry the PRISM+ mark; job subheader does not repeat it", () => {
    const layout = read("src/app/(tabs)/_layout.jsx");
    expect(layout).toContain("<BrandMark size={20} />");
    expect(read("src/app/sign-in.jsx")).toContain("<BrandMark size={32} />");
    expect(read("src/components/JobDetail/JobHeader.jsx")).not.toMatch(/<BrandMark/);
    const app = JSON.parse(read("app.json")).expo;
    expect(JSON.stringify(app.plugins)).toContain("splash-icon.png");
  });
});
