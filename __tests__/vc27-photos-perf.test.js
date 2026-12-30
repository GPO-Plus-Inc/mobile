// vc27: Photos gallery expo-image caching. Presigned S3 URLs change on every list response, so the
// gallery thumbnails and the lightbox image use a stable cacheKey (user + photo id + variant),
// cachePolicy "memory-disk" and a matching recyclingKey. Photo visibility and filtering are unchanged.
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


const byTestId = (tree, id) => tree.root.findAll((n) => n.props?.testID === id && typeof n.type === "string");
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


const { photoImageCacheKey } = require("../src/utils/photoImageCache");

const presigned = (id, stamp) =>
  "https://bucket.s3.us-east-1.amazonaws.com/stage/uploads/org/o1/job/j1/photos/" + id +
  ".jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=" + stamp + "&X-Amz-Expires=300&X-Amz-Signature=sig" + stamp;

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
  mockState.filters = { drivers: [], customers: [], locations: [], purposes: [], sources: [] };
  mockState.throwNetwork = false;
  signIn("Technician");
});

describe("photoImageCacheKey", () => {
  test("stable per user, photo and variant; thumb and full differ", () => {
    expect(photoImageCacheKey("u1", "p1", "thumb")).toBe("photo:u1:p1:thumb");
    expect(photoImageCacheKey("u1", "p1", "full")).toBe("photo:u1:p1:full");
    expect(photoImageCacheKey("u1", "p1", "thumb")).toBe(photoImageCacheKey("u1", "p1", "thumb"));
  });
  test("different users never share a key for the same photo", () => {
    expect(photoImageCacheKey("u1", "p1", "thumb")).not.toBe(photoImageCacheKey("u2", "p1", "thumb"));
  });
  test("missing or unsafe ids give undefined (expo-image default key)", () => {
    for (const bad of [undefined, null, "", "  ", "a b", "a:b", {}, []])
      expect(photoImageCacheKey(bad, "p1", "thumb")).toBeUndefined();
    expect(photoImageCacheKey("u1", null, "thumb")).toBeUndefined();
  });
});

describe("Photos gallery image caching", () => {
  test("thumbnails use memory-disk and a stable key across two loads with different presigned URLs", async () => {
    mockState.photos = [
      PHOTO("p1", { url: presigned("p1", "20261230T210000Z"), thumbnail_url: presigned("p1", "20261230T210000Z") }),
      PHOTO("p2", { url: presigned("p2", "20261230T210000Z"), thumbnail_url: presigned("p2", "20261230T210000Z") }),
    ];
    let tree = await renderPhotos();
    const first = byTestId(tree, "photo-thumb-img").map((n) => n.props);
    expect(first).toHaveLength(2);
    for (const p of first) {
      expect(p.cachePolicy).toBe("memory-disk");
      expect(p.source.cacheKey).toMatch(/^photo:u1:p[12]:thumb$/);
      expect(p.recyclingKey).toBe(p.source.cacheKey);
    }
    await act(async () => tree.unmount());

    mockState.photos = [
      PHOTO("p1", { url: presigned("p1", "20261230T220000Z"), thumbnail_url: presigned("p1", "20261230T220000Z") }),
      PHOTO("p2", { url: presigned("p2", "20261230T220000Z"), thumbnail_url: presigned("p2", "20261230T220000Z") }),
    ];
    tree = await renderPhotos();
    const second = byTestId(tree, "photo-thumb-img").map((n) => n.props);
    expect(second.map((p) => p.source.uri)).not.toEqual(first.map((p) => p.source.uri));
    expect(second.map((p) => p.source.cacheKey)).toEqual(first.map((p) => p.source.cacheKey));
    await act(async () => tree.unmount());
  });

  test("a different signed-in user gets different keys for the same photos", async () => {
    mockState.photos = [PHOTO("p1")];
    let tree = await renderPhotos();
    const k1 = byTestId(tree, "photo-thumb-img")[0].props.source.cacheKey;
    await act(async () => tree.unmount());
    const { useAuthStore } = require("../src/utils/auth/store");
    useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u2", role: "Technician", organizationId: "o1" } });
    tree = await renderPhotos();
    const k2 = byTestId(tree, "photo-thumb-img")[0].props.source.cacheKey;
    expect(k1).toBe("photo:u1:p1:thumb");
    expect(k2).toBe("photo:u2:p1:thumb");
    await act(async () => tree.unmount());
  });

  test("lightbox full image uses memory-disk and the full variant key", async () => {
    mockState.photos = [PHOTO("p1", { url: presigned("p1", "20261230T210000Z") })];
    const tree = await renderPhotos();
    await act(async () => pressable(tree, "photo-card-p1").props.onPress());
    await tick(20);
    const img = byTestId(tree, "lightbox-img");
    expect(img.length).toBeGreaterThan(0);
    expect(img[0].props.cachePolicy).toBe("memory-disk");
    expect(img[0].props.source.cacheKey).toBe("photo:u1:p1:full");
    expect(img[0].props.recyclingKey).toBe("photo:u1:p1:full");
    await act(async () => tree.unmount());
  });

  test("unsafe photo URLs are still refused (safePhotoUrl unchanged)", async () => {
    mockState.photos = [PHOTO("p1", { url: "javascript:alert(1)", thumbnail_url: "http://evil.example/x.jpg" })];
    const tree = await renderPhotos();
    expect(byTestId(tree, "photo-thumb-img")).toHaveLength(0);
    expect(byTestId(tree, "photo-thumb-unavailable").length).toBeGreaterThan(0);
    await act(async () => tree.unmount());
  });
});
