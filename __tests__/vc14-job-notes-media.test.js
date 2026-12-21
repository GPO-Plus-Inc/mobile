// vc14: Per-Job Driver Notes with Photo & Video Attachments (api/job-notes-media).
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
jest.mock("@/utils/photoPrep", () => ({
  convertToJpeg: jest.fn(async (uri) => ({
    uri: uri.replace(/\.jpg$/, ".jpeg"),
    size: 200000,
    width: 1200,
    height: 900,
    contentType: "image/jpeg",
  })),
}));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn(async () => ({ type: "dismiss" })) }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 16, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }) => children,
  SafeAreaView: ({ children }) => children,
}));
jest.mock("lucide-react-native", () => {
  const R = require("react");
  return new Proxy({}, { get: () => () => R.createElement("Icon") });
});

import * as ImagePicker from "expo-image-picker";
import * as WebBrowser from "expo-web-browser";
import { convertToJpeg } from "@/utils/photoPrep";
import { createV1Api, putNoteFileToGrant } from "../src/api/v1";
import {
  MAX_NOTE_ATTACHMENTS,
  MAX_NOTE_PHOTO_BYTES,
  MAX_NOTE_VIDEO_BYTES,
  NOTE_MESSAGES,
  formatBytes,
  formatDuration,
  inferAttachmentContentType,
  normalizeNote,
  safeNoteMediaUrl,
  validateNoteAttachment,
  validateNoteDraft,
  videoPlayerHtml,
  noteErrorMessage,
} from "../src/utils/jobNotes";
import { JobNotesSection, NOTE_LIGHTBOX_CLOSE_COLOR } from "../src/components/JobDetail/JobNotesSection";

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
};
const byTestId = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");
const press = async (tree, id) => {
  const node = tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.props.onPress === "function")[0];
  if (!node) throw new Error("no pressable " + id);
  await act(async () => { node.props.onPress(); });
  await flush();
};
const texts = (tree) =>
  tree.root.findAll((n) => typeof n.type === "string").flatMap((n) => React.Children.toArray(n.props.children).filter((c) => typeof c === "string"));

const RAW = "RAW SERVER MESSAGE: relation job_notes violates constraint";

function note(id, extra = {}) {
  return {
    id,
    job_id: "job-1",
    author_id: "u1",
    author_name: "Dana Driver",
    text: "Note " + id,
    created_at: "2026-12-20T20:00:00.000Z",
    attachments: [],
    ...extra,
  };
}

// In-memory fake API matching the hook's dependency surface.
function fakeApi(overrides = {}) {
  const calls = [];
  const state = { pages: {}, progressSteps: [0.5] };
  const api = {
    calls,
    state,
    listJobNotes: jest.fn(async (jobId, { limit, offset }) => {
      calls.push(["list", jobId, limit, offset]);
      const p = state.pages[offset] || { notes: [], total: 0 };
      return { ok: true, status: 200, data: { success: true, ...p, limit, offset, order: "newest_first" } };
    }),
    requestJobNoteUploadUrl: jest.fn(async (jobId, body) => {
      calls.push(["presign", jobId, body]);
      return {
        ok: true,
        status: 201,
        data: {
          success: true,
          upload: {
            upload_url: "https://bucket.s3.amazonaws.com/k/" + calls.length + "?sig=x",
            method: "PUT",
            headers: { "content-type": body.contentType },
            storage_key: "notes/" + calls.length,
            kind: body.contentType.startsWith("video/") ? "video" : "photo",
            content_type: body.contentType,
          },
        },
      };
    }),
    putJobNoteUpload: jest.fn(async (url, opts) => {
      calls.push(["put", url, opts]);
      for (const s of state.progressSteps) opts.onProgress && opts.onProgress(s);
      return { ok: true, status: 200 };
    }),
    createJobNote: jest.fn(async (jobId, body) => {
      calls.push(["create", jobId, body]);
      return {
        ok: true,
        status: 201,
        data: {
          success: true,
          note: note("new-" + calls.length, {
            text: body.text || "",
            attachments: (body.attachments || []).map((a, i) => ({
              id: "na-" + i,
              kind: a.content_type.startsWith("video/") ? "video" : "photo",
              content_type: a.content_type,
              url: "https://cdn.example.com/" + a.storage_key,
              size_bytes: 1000,
              filename: a.filename,
              duration_ms: a.duration_ms,
            })),
          }),
        },
      };
    }),
    ...overrides,
  };
  return api;
}

async function renderSection(api, jobId = "job-1") {
  let tree;
  await act(async () => {
    tree = renderer.create(React.createElement(JobNotesSection, { jobId, api }));
  });
  await flush();
  return tree;
}

async function typeText(tree, value) {
  const input = tree.root.findAll((n) => n.props && n.props.testID === "job-note-input" && typeof n.props.onChangeText === "function")[0];
  await act(async () => { input.props.onChangeText(value); });
  await flush();
}

beforeEach(() => {
  jest.clearAllMocks();
  ImagePicker.requestCameraPermissionsAsync.mockResolvedValue({ granted: true });
  ImagePicker.launchCameraAsync.mockResolvedValue({ canceled: true, assets: [] });
});

describe("validation helpers", () => {
  test("allowed photo and video types within limits pass", () => {
    for (const t of ["image/jpeg", "image/png", "image/webp", "image/jpg", "IMAGE/JPEG"]) {
      expect(validateNoteAttachment({ contentType: t, size: MAX_NOTE_PHOTO_BYTES })).toBeNull();
    }
    for (const t of ["video/mp4", "video/quicktime", "video/webm", "video/3gpp"]) {
      expect(validateNoteAttachment({ contentType: t, size: MAX_NOTE_VIDEO_BYTES })).toBeNull();
    }
  });
  test("disallowed types are refused with fixed copy", () => {
    expect(validateNoteAttachment({ contentType: "image/heic", size: 10 })).toBe(NOTE_MESSAGES.unsupportedPhoto);
    expect(validateNoteAttachment({ contentType: "image/gif", size: 10 })).toBe(NOTE_MESSAGES.unsupportedPhoto);
    expect(validateNoteAttachment({ contentType: "video/x-msvideo", size: 10 })).toBe(NOTE_MESSAGES.unsupportedVideo);
    expect(validateNoteAttachment({ contentType: "application/pdf", size: 10 })).toBe(NOTE_MESSAGES.unsupportedType);
  });
  test("15 MB photo and 100 MB video limits; empty refused", () => {
    expect(validateNoteAttachment({ contentType: "image/png", size: MAX_NOTE_PHOTO_BYTES + 1 })).toBe(NOTE_MESSAGES.photoTooLarge);
    expect(validateNoteAttachment({ contentType: "video/mp4", size: MAX_NOTE_VIDEO_BYTES + 1 })).toBe(NOTE_MESSAGES.videoTooLarge);
    expect(validateNoteAttachment({ contentType: "video/mp4", size: MAX_NOTE_PHOTO_BYTES + 1 })).toBeNull();
    expect(validateNoteAttachment({ contentType: "image/png", size: 0 })).toBe(NOTE_MESSAGES.emptyFile);
  });
  test("draft: empty rejected, 4000 chars ok, 4001 refused, max 10 attachments", () => {
    expect(validateNoteDraft({ text: "   ", attachmentCount: 0 })).toBe(NOTE_MESSAGES.emptyNote);
    expect(validateNoteDraft({ text: "", attachmentCount: 1 })).toBeNull();
    expect(validateNoteDraft({ text: " hi ", attachmentCount: 0 })).toBeNull();
    expect(validateNoteDraft({ text: "a".repeat(4000), attachmentCount: 0 })).toBeNull();
    expect(validateNoteDraft({ text: "a".repeat(4001), attachmentCount: 0 })).toBe(NOTE_MESSAGES.textTooLong);
    expect(validateNoteDraft({ text: "x", attachmentCount: MAX_NOTE_ATTACHMENTS })).toBeNull();
    expect(validateNoteDraft({ text: "x", attachmentCount: 11 })).toBe(NOTE_MESSAGES.tooManyAttachments);
  });
  test("content type inference from mimeType, filename or extension", () => {
    expect(inferAttachmentContentType({ mimeType: "video/quicktime", uri: "file:///c/a.mov" }, "video")).toBe("video/quicktime");
    expect(inferAttachmentContentType({ uri: "file:///c/clip.MOV" }, "video")).toBe("video/quicktime");
    expect(inferAttachmentContentType({ fileName: "v.3gp", uri: "file:///c/x" }, "video")).toBe("video/3gpp");
    expect(inferAttachmentContentType({ uri: "content://media/1" }, "video")).toBe("video/mp4");
    expect(inferAttachmentContentType({ uri: "file:///c/p.webp" }, "photo")).toBe("image/webp");
    expect(inferAttachmentContentType({ mimeType: "image/jpg", uri: "file:///c/p" }, "photo")).toBe("image/jpeg");
  });
  test("https-only media URL check", () => {
    expect(safeNoteMediaUrl("https://cdn.example.com/a.jpg?sig=1")).toBe("https://cdn.example.com/a.jpg?sig=1");
    for (const bad of ["http://cdn.example.com/a.jpg", "javascript:alert(1)", "data:text/html,x", "file:///a.jpg", "//cdn/a", "", null, "https://u:p@h/a"]) {
      expect(safeNoteMediaUrl(bad)).toBeNull();
    }
  });
  test("normalizeNote drops unsafe attachment URLs; formatters", () => {
    const n = normalizeNote(note("1", { attachments: [{ id: "a", kind: "photo", url: "http://x/y.jpg" }] }));
    expect(n.attachments[0].url).toBeNull();
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatDuration(65000)).toBe("1:05");
    expect(formatDuration(0)).toBe("");
  });
  test("video player HTML only for https and escapes attributes", () => {
    expect(videoPlayerHtml("http://x/v.mp4")).toBeNull();
    const html = videoPlayerHtml('https://x/v.mp4?a=1&b="2"');
    expect(html).toContain("<video");
    expect(html).not.toContain('b="2"');
  });
  test("error mapper never returns server text", () => {
    const r = { ok: false, status: 500, data: { error: RAW } };
    for (const phase of ["load", "upload", "save"]) expect(noteErrorMessage(r, phase)).not.toContain("RAW");
    expect(noteErrorMessage(null, "save")).toBe(NOTE_MESSAGES.network);
    expect(noteErrorMessage({ status: 403 }, "load")).toBe(NOTE_MESSAGES.loadForbidden);
  });
});

describe("API helpers (real createV1Api over a fake transport)", () => {
  function transport(handler) {
    const reqs = [];
    const request = async (p, init) => {
      reqs.push({ path: String(p), init });
      const r = handler(String(p), init) || { status: 200, body: {} };
      const text = JSON.stringify(r.body);
      return { ok: r.status < 300, status: r.status, text: async () => text, json: async () => r.body, headers: { get: () => null } };
    };
    return { reqs, api: createV1Api(request) };
  }

  test("listJobNotes GETs /v1/jobs/:id/notes with limit and offset", async () => {
    const { reqs, api } = transport(() => ({ status: 200, body: { success: true, notes: [], total: 0 } }));
    const r = await api.listJobNotes("job 1", { limit: 20, offset: 40 });
    expect(r.ok).toBe(true);
    expect(reqs[0].path).toBe("/v1/jobs/job%201/notes?limit=20&offset=40");
    expect((reqs[0].init.method || "GET")).toBe("GET");
    await api.listJobNotes("j");
    expect(reqs[1].path).toBe("/v1/jobs/j/notes?limit=20&offset=0");
  });

  test("requestJobNoteUploadUrl POSTs content_type, byte_size, filename", async () => {
    const { reqs, api } = transport(() => ({ status: 201, body: { success: true, upload: {} } }));
    await api.requestJobNoteUploadUrl("j1", { contentType: "video/mp4", byteSize: 123, filename: "v.mp4" });
    expect(reqs[0].path).toBe("/v1/jobs/j1/notes/uploads");
    expect(reqs[0].init.method).toBe("POST");
    expect(JSON.parse(reqs[0].init.body)).toEqual({ content_type: "video/mp4", byte_size: 123, filename: "v.mp4" });
    await api.requestJobNoteUploadUrl("j1", { contentType: "image/jpeg", byteSize: 5 });
    expect(JSON.parse(reqs[1].init.body)).toEqual({ content_type: "image/jpeg", byte_size: 5 });
  });

  test("createJobNote POSTs trimmed text and whitelisted attachment fields", async () => {
    const { reqs, api } = transport(() => ({ status: 201, body: { success: true, note: note("n") } }));
    await api.createJobNote("j1", {
      text: "  hello  ",
      attachments: [{ storage_key: "k1", content_type: "video/mp4", filename: "v.mp4", duration_ms: 3000, width: 10, height: 20, url: "x", evil: 1 }],
    });
    expect(reqs[0].path).toBe("/v1/jobs/j1/notes");
    expect(reqs[0].init.method).toBe("POST");
    expect(JSON.parse(reqs[0].init.body)).toEqual({
      text: "hello",
      attachments: [{ storage_key: "k1", content_type: "video/mp4", filename: "v.mp4", duration_ms: 3000, width: 10, height: 20 }],
    });
    await api.createJobNote("j1", { attachments: [{ storage_key: "k2", content_type: "image/jpeg" }] });
    expect(JSON.parse(reqs[1].init.body)).toEqual({ attachments: [{ storage_key: "k2", content_type: "image/jpeg" }] });
  });

  test("presigned PUT: binary from file, no Authorization to S3, progress reported", async () => {
    const seen = [];
    const fileSystem = {
      FileSystemUploadType: { BINARY_CONTENT: 0 },
      createUploadTask: (url, uri, options, cb) => ({
        uploadAsync: async () => {
          seen.push({ url, uri, options });
          cb && cb({ totalBytesSent: 50, totalBytesExpectedToSend: 200 });
          return { status: 200 };
        },
      }),
    };
    const getAccessToken = jest.fn(async () => "secret-token");
    const progress = [];
    const r = await putNoteFileToGrant(
      "https://bucket.s3.amazonaws.com/k?X-Amz-Signature=abc",
      { uri: "file:///cache/a.jpg", contentType: "image/jpeg", headers: { "content-type": "image/jpeg", Authorization: "Bearer leak" }, onProgress: (p) => progress.push(p) },
      { fileSystem, getAccessToken, getBaseUrl: () => "https://api.example.com" },
    );
    expect(r).toEqual({ ok: true, status: 200 });
    expect(seen[0].uri).toBe("file:///cache/a.jpg");
    expect(seen[0].options.httpMethod).toBe("PUT");
    expect(seen[0].options.uploadType).toBe(0);
    const keys = Object.keys(seen[0].options.headers).map((k) => k.toLowerCase());
    expect(keys).not.toContain("authorization");
    expect(getAccessToken).not.toHaveBeenCalled();
    expect(progress).toEqual([0.25, 1]);
  });

  test("presigned PUT refuses plain http third-party URLs and reports failures", async () => {
    const fileSystem = { uploadAsync: jest.fn(async () => ({ status: 403 })) };
    const bad = await putNoteFileToGrant("http://evil.example.com/k", { uri: "file:///a", contentType: "image/jpeg" }, { fileSystem, getBaseUrl: () => "https://api.example.com" });
    expect(bad.ok).toBe(false);
    expect(fileSystem.uploadAsync).not.toHaveBeenCalled();
    const r = await putNoteFileToGrant("https://bucket.s3.amazonaws.com/k", { uri: "file:///a", contentType: "image/jpeg" }, { fileSystem, getBaseUrl: () => "https://api.example.com" });
    expect(r).toEqual({ ok: false, status: 403 });
  });
});

describe("Job Notes section: rendering, pagination, media", () => {
  test("renders notes newest first with author, text and attachments; empty state", async () => {
    const api = fakeApi();
    api.state.pages[0] = {
      notes: [
        note("n2", { text: "Second newest", attachments: [
          { id: "p1", kind: "photo", content_type: "image/jpeg", url: "https://cdn.example.com/p1.jpg", size_bytes: 1000 },
          { id: "v1", kind: "video", content_type: "video/mp4", url: "https://cdn.example.com/v1.mp4", size_bytes: 5 * 1024 * 1024, filename: "clip.mp4", duration_ms: 65000 },
        ] }),
        note("n1", { text: "Older" }),
      ],
      total: 2,
    };
    const tree = await renderSection(api);
    expect(api.listJobNotes).toHaveBeenCalledWith("job-1", { limit: 20, offset: 0 });
    const t = texts(tree);
    expect(t).toContain("Job Notes");
    expect(t.indexOf("Second newest")).toBeLessThan(t.indexOf("Older"));
    expect(t).toContain("Dana Driver");
    expect(byTestId(tree, "note-photo-p1")).toHaveLength(1);
    expect(t.join(" ")).toContain("1:05");
    expect(byTestId(tree, "job-notes-load-more")).toHaveLength(0);
    await act(async () => tree.unmount());

    const empty = await renderSection(fakeApi());
    expect(byTestId(empty, "job-notes-empty")).toHaveLength(1);
    await act(async () => empty.unmount());
  });

  test("Load More fetches the next offset and appends without duplicates", async () => {
    const api = fakeApi();
    api.state.pages[0] = { notes: [note("a"), note("b")], total: 3 };
    api.state.pages[2] = { notes: [note("b"), note("c")], total: 3 };
    const tree = await renderSection(api);
    expect(byTestId(tree, "job-notes-load-more").length).toBeGreaterThan(0);
    await press(tree, "job-notes-load-more");
    expect(api.listJobNotes).toHaveBeenLastCalledWith("job-1", { limit: 20, offset: 2 });
    expect(byTestId(tree, "job-note-a")).toHaveLength(1);
    expect(byTestId(tree, "job-note-b")).toHaveLength(1);
    expect(byTestId(tree, "job-note-c")).toHaveLength(1);
    expect(byTestId(tree, "job-notes-load-more")).toHaveLength(0);
    await act(async () => tree.unmount());
  });

  test("load failure shows fixed copy with Retry, never raw server text", async () => {
    const api = fakeApi({ listJobNotes: jest.fn(async () => ({ ok: false, status: 500, data: { error: RAW } })) });
    const tree = await renderSection(api);
    expect(texts(tree)).toContain(NOTE_MESSAGES.loadFailed);
    expect(texts(tree).join(" ")).not.toContain("RAW SERVER");
    api.listJobNotes.mockImplementation(async () => ({ ok: true, status: 200, data: { notes: [note("z")], total: 1 } }));
    await press(tree, "job-notes-retry");
    expect(byTestId(tree, "job-note-z")).toHaveLength(1);
    await act(async () => tree.unmount());
  });

  test("photo lightbox opens and closes with the pinned red Close button above the safe area", async () => {
    const api = fakeApi();
    api.state.pages[0] = { notes: [note("n", { attachments: [{ id: "p1", kind: "photo", url: "https://cdn.example.com/p1.jpg" }] })], total: 1 };
    const tree = await renderSection(api);
    await press(tree, "note-photo-p1");
    expect(byTestId(tree, "note-photo-lightbox")).toHaveLength(1);
    const close = byTestId(tree, "note-lightbox-close")[0];
    const flat = Object.assign({}, ...[].concat(close.props.style).filter(Boolean));
    expect(flat.backgroundColor).toBe("#DC2626");
    expect(NOTE_LIGHTBOX_CLOSE_COLOR).toBe("#DC2626");
    expect(flat.top).toBe(34);
    expect(flat.right).toBe(12);
    await press(tree, "note-lightbox-close");
    expect(byTestId(tree, "note-photo-lightbox")).toHaveLength(0);
    await act(async () => tree.unmount());
  });

  test("video Play opens the https video in the in-app browser; unsafe URLs cannot be opened", async () => {
    const api = fakeApi();
    api.state.pages[0] = { notes: [note("n", { attachments: [
      { id: "v1", kind: "video", url: "https://cdn.example.com/v1.mp4" },
      { id: "v2", kind: "video", url: "javascript:alert(1)" },
      { id: "v3", kind: "video", url: "http://cdn.example.com/v3.mp4" },
    ] })], total: 1 };
    const tree = await renderSection(api);
    await press(tree, "note-video-play-v1");
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith("https://cdn.example.com/v1.mp4");
    for (const id of ["v2", "v3"]) {
      const unsafe = tree.root.findAll((n) => n.props && n.props.testID === "note-video-play-" + id && typeof n.props.onPress === "function")[0];
      expect(unsafe.props.disabled).toBe(true);
    }
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  });

  test("video open failure shows fixed copy", async () => {
    WebBrowser.openBrowserAsync.mockRejectedValueOnce(new Error("native detail"));
    const api = fakeApi();
    api.state.pages[0] = { notes: [note("n", { attachments: [{ id: "v1", kind: "video", url: "https://cdn.example.com/v1.mp4" }] })], total: 1 };
    const tree = await renderSection(api);
    await press(tree, "note-video-play-v1");
    expect(texts(tree)).toContain(NOTE_MESSAGES.videoOpenFailed);
    await act(async () => tree.unmount());
  });
});

describe("Job Notes submit flow", () => {
  test("text-only note: POST create, prepended, draft cleared", async () => {
    const api = fakeApi();
    api.state.pages[0] = { notes: [note("old")], total: 1 };
    const tree = await renderSection(api);
    await typeText(tree, "  Gate code is 1234  ");
    await press(tree, "job-note-submit");
    expect(api.createJobNote).toHaveBeenCalledWith("job-1", { text: "Gate code is 1234" });
    expect(api.requestJobNoteUploadUrl).not.toHaveBeenCalled();
    const t = texts(tree);
    expect(t.indexOf("Gate code is 1234")).toBeLessThan(t.indexOf("Note old"));
    const input = tree.root.findAll((n) => n.props && n.props.testID === "job-note-input" && typeof n.type === "string")[0];
    expect(input.props.value).toBe("");
    await act(async () => tree.unmount());
  });

  test("live camera photo: staged, presigned, PUT, attached on create", async () => {
    const api = fakeApi();
    ImagePicker.launchCameraAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///cache/ImagePicker/c1.jpg", fileName: "c1.jpg", type: "image", width: 100, height: 80 }] });
    const tree = await renderSection(api);
    await press(tree, "job-note-add-photo");
    expect(ImagePicker.launchCameraAsync).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: ["images"], allowsEditing: false }));
    expect(convertToJpeg).toHaveBeenCalled();
    expect(byTestId(tree, "note-pending-att-1")).toHaveLength(1);
    await press(tree, "job-note-submit");
    expect(api.requestJobNoteUploadUrl).toHaveBeenCalledWith("job-1", { contentType: "image/jpeg", byteSize: 200000, filename: "c1.jpg" });
    const put = api.calls.find((c) => c[0] === "put");
    expect(put[2].uri).toBe("file:///cache/ImagePicker/c1.jpeg");
    expect(api.createJobNote).toHaveBeenCalledWith("job-1", {
      attachments: [{ storage_key: expect.any(String), content_type: "image/jpeg", filename: "c1.jpg", width: 1200, height: 900 }],
    });
    expect(byTestId(tree, "note-pending-att-1")).toHaveLength(0);
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test("live camera video with text: upload progress shown, duration sent", async () => {
    let release;
    const api = fakeApi();
    api.state.progressSteps = [];
    api.putJobNoteUpload.mockImplementation(async (url, opts) => {
      api.calls.push(["put", url, opts]);
      opts.onProgress(0.4);
      await new Promise((res) => { release = res; });
      opts.onProgress(1);
      return { ok: true, status: 200 };
    });
    ImagePicker.launchCameraAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///cache/ImagePicker/v1.mp4", mimeType: "video/mp4", type: "video", fileSize: 3000000, duration: 4200, width: 1920, height: 1080 }] });
    const tree = await renderSection(api);
    await press(tree, "job-note-record-video");
    expect(ImagePicker.launchCameraAsync).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: ["videos"], allowsEditing: false }));
    await typeText(tree, "Shelf before restock");
    let submitDone;
    await act(async () => {
      const btn = tree.root.findAll((n) => n.props && n.props.testID === "job-note-submit" && typeof n.props.onPress === "function")[0];
      submitDone = btn.props.onPress();
    });
    await flush();
    expect(texts(tree)).toContain("Uploading…");
    const bar = tree.root.findAll((n) => n.props && n.props.testID === "note-progress-att-1" && n.props.accessibilityValue)[0];
    expect(bar.props.accessibilityValue.now).toBe(40);
    await act(async () => { release(); await submitDone; });
    await flush();
    expect(api.requestJobNoteUploadUrl).toHaveBeenCalledWith("job-1", { contentType: "video/mp4", byteSize: 3000000, filename: "v1.mp4" });
    expect(api.createJobNote).toHaveBeenCalledWith("job-1", {
      text: "Shelf before restock",
      attachments: [{ storage_key: expect.any(String), content_type: "video/mp4", filename: "v1.mp4", duration_ms: 4200, width: 1920, height: 1080 }],
    });
    await act(async () => tree.unmount());
  });

  test("pending attachment can be removed before submit", async () => {
    const api = fakeApi();
    ImagePicker.launchCameraAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///cache/ImagePicker/c1.jpg", type: "image" }] });
    const tree = await renderSection(api);
    await press(tree, "job-note-add-photo");
    await press(tree, "note-pending-remove-att-1");
    expect(byTestId(tree, "note-pending-att-1")).toHaveLength(0);
    await act(async () => tree.unmount());
  });

  test("oversized video is refused locally with fixed copy", async () => {
    const api = fakeApi();
    ImagePicker.launchCameraAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///cache/v.mp4", mimeType: "video/mp4", type: "video", fileSize: MAX_NOTE_VIDEO_BYTES + 1 }] });
    const tree = await renderSection(api);
    await press(tree, "job-note-record-video");
    expect(texts(tree)).toContain(NOTE_MESSAGES.videoTooLarge);
    expect(tree.root.findAll((n) => n.props && /^note-pending-att-/.test(String(n.props.testID)) && typeof n.type === "string")).toHaveLength(0);
    await act(async () => tree.unmount());
  });

  test("upload failure: fixed error, draft kept, retry reuses nothing broken and succeeds", async () => {
    const api = fakeApi();
    api.putJobNoteUpload.mockImplementationOnce(async () => ({ ok: false, status: 500 }));
    ImagePicker.launchCameraAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///cache/ImagePicker/c1.jpg", type: "image" }] });
    const tree = await renderSection(api);
    await press(tree, "job-note-add-photo");
    await typeText(tree, "keep me");
    await press(tree, "job-note-submit");
    expect(texts(tree)).toContain(NOTE_MESSAGES.uploadFailed);
    expect(api.createJobNote).not.toHaveBeenCalled();
    expect(byTestId(tree, "note-pending-att-1")).toHaveLength(1);
    await press(tree, "job-note-submit");
    expect(api.createJobNote).toHaveBeenCalledTimes(1);
    expect(byTestId(tree, "note-pending-att-1")).toHaveLength(0);
    await act(async () => tree.unmount());
  });

  test("create failure shows fixed copy, never raw server text; retry does not re-upload", async () => {
    const api = fakeApi();
    api.createJobNote.mockImplementationOnce(async () => ({ ok: false, status: 500, data: { error: RAW } }));
    ImagePicker.launchCameraAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///cache/ImagePicker/c1.jpg", type: "image" }] });
    const tree = await renderSection(api);
    await press(tree, "job-note-add-photo");
    await press(tree, "job-note-submit");
    expect(texts(tree)).toContain(NOTE_MESSAGES.saveFailed);
    expect(texts(tree).join(" ")).not.toContain("RAW SERVER");
    await press(tree, "job-note-submit");
    expect(api.putJobNoteUpload).toHaveBeenCalledTimes(1);
    expect(api.createJobNote).toHaveBeenCalledTimes(2);
    await act(async () => tree.unmount());
  });

  test("double submit is prevented while a submit is in flight", async () => {
    let release;
    const api = fakeApi();
    api.createJobNote.mockImplementation(async (jobId, body) => {
      await new Promise((res) => { release = res; });
      return { ok: true, status: 201, data: { success: true, note: note("d1", { text: body.text }) } };
    });
    const tree = await renderSection(api);
    await typeText(tree, "once");
    const btn = () => tree.root.findAll((n) => n.props && n.props.testID === "job-note-submit" && typeof n.props.onPress === "function")[0];
    let p1;
    await act(async () => { p1 = btn().props.onPress(); btn().props.onPress(); });
    await flush();
    expect(texts(tree)).toContain("Saving…");
    await act(async () => { release(); await p1; });
    await flush();
    expect(api.createJobNote).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  });

  test("empty draft cannot be submitted", async () => {
    const api = fakeApi();
    const tree = await renderSection(api);
    const btn = tree.root.findAll((n) => n.props && n.props.testID === "job-note-submit" && typeof n.props.onPress === "function")[0];
    expect(btn.props.disabled).toBe(true);
    await act(async () => tree.unmount());
  });

  test("character counter appears near the 4000 limit", async () => {
    const tree = await renderSection(fakeApi());
    await typeText(tree, "a".repeat(100));
    expect(byTestId(tree, "job-note-counter")).toHaveLength(0);
    await typeText(tree, "a".repeat(3700));
    expect(texts(tree)).toContain("3700 / 4000");
    await act(async () => tree.unmount());
  });
});

describe("MQA-25: Job Notes is live-camera only", () => {
  const FILES = ["src/hooks/useJobNotes.js", "src/components/JobDetail/JobNotesSection.jsx", "src/utils/jobNotes.js"];
  test("static: no library / gallery picker API or UI in Job Notes code", () => {
    for (const f of FILES) {
      const s = read(f);
      expect(s).not.toMatch(/launchImageLibraryAsync|requestMediaLibraryPermissionsAsync|expo-media-library|expo-document-picker/);
      expect(s).not.toMatch(/photo-library-|onPickLibrary|Choose from (Library|Gallery)|From (Library|Gallery)|Photo Library|Camera Roll/i);
    }
    const hook = read("src/hooks/useJobNotes.js");
    expect((hook.match(/ImagePicker\.launchCameraAsync\(/g) || []).length).toBe(1);
    expect(read("src/app/(tabs)/job/[id].jsx")).toContain("<JobNotesSection");
  });
  test("camera permission denied: no launch, no library fallback", async () => {
    ImagePicker.requestCameraPermissionsAsync.mockResolvedValue({ granted: false });
    const tree = await renderSection(fakeApi());
    await press(tree, "job-note-add-photo");
    await press(tree, "job-note-record-video");
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(texts(tree)).toContain(NOTE_MESSAGES.cameraPermission);
    await act(async () => tree.unmount());
  });
  test("no library / gallery wording rendered", async () => {
    const tree = await renderSection(fakeApi());
    expect(texts(tree).join(" ")).not.toMatch(/library|gallery|camera roll|choose from/i);
    await act(async () => tree.unmount());
  });
});
