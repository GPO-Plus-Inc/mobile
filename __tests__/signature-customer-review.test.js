// Optional Customer Review (1-5 stars + written feedback) on the customer signature step.
// SPEC.md (/workspace/prism/service-report-template/SPEC.md, approved Dec 19, 2026):
// POST /v1/jobs/:jobId/signatures accepts optional customerRating (integer 1..5) and optional
// customerFeedback (trimmed, max 2000 chars); skipped fields may be omitted or null.
const mockAlerts = [];
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));

const mockFiles = new Map();
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///data/user/0/app/cache/",
  documentDirectory: "file:///data/user/0/app/files/",
  EncodingType: { Base64: "base64" },
  makeDirectoryAsync: jest.fn(async () => {}),
  writeAsStringAsync: jest.fn(async (uri, contents) => { mockFiles.set(uri, contents); }),
  getInfoAsync: jest.fn(async (uri) => ({ exists: mockFiles.has(uri) })),
  deleteAsync: jest.fn(async (uri) => { mockFiles.delete(uri); }),
}));
jest.mock("../src/api/uploadPut", () => ({ putUpload: jest.fn(async () => ({ ok: true, status: 200, text: async () => "" })) }));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("lucide-react-native", () => {
  const React = require("react");
  return new Proxy({}, { get: () => () => React.createElement("Icon") });
});
jest.mock("react-native-gesture-handler", () => {
  const actual = jest.requireActual("react-native-gesture-handler");
  const React = require("react");
  function GestureHandlerRootView({ children, style }) { return React.createElement("GestureHandlerRootView", { style }, children); }
  return { ...actual, GestureHandlerRootView };
});
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const ok = async () => ({ ok: true, status: 200, data: {} });
  return { ...actual, v1: {
    headMe: jest.fn(async () => ({ status: 200 })),
    getJob: jest.fn(async () => ({ ok: true, status: 200, data: { job: { id: "j1" }, checklist: [], attachments: [], signatures: [] } })),
    uploadJobFile: jest.fn(async () => ({ ok: true, url: "https://files.example.invalid/s.png", storageKey: "org/s.png" })),
    createSignature: jest.fn(async () => ({ ok: true, status: 201, data: { id: "sig1" } })),
    presignUpload: jest.fn(async () => ({ ok: true, status: 200, data: { upload_url: "https://s3.example.invalid/put", method: "PUT", headers: { "Content-Type": "image/png" }, file_url: "https://files.example.invalid/s.png", storage_key: "org/s.png" } })),
    createAttachment: jest.fn(ok), postLocationBatch: jest.fn(ok), createActivity: jest.fn(ok),
    putChecklist: jest.fn(ok), updatePlanogramCell: jest.fn(ok),
  } };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert, TextInput } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { v1, createV1Api } from "../src/api/v1";
import { useSignatureCapture } from "../src/hooks/useSignatureCapture";
import { useAuthStore } from "../src/utils/auth/store";
import { queryClient } from "../src/utils/queryClient";
import { queueSignatureOffline } from "../src/utils/offlineCapture";
import { blobFromFileUri, writeSignatureFile, signatureFileExists, LocalFileError } from "../src/utils/signatureFile";
import { processQueue, createOperation } from "../__fixtures__/ownedQueue";
import { __resetQueueStoreForTests } from "../src/api/offlineQueueStore";
import { __resetNetworkStateForTests } from "../src/utils/networkState";
import {
  normalizeCustomerRating,
  normalizeCustomerFeedback,
  customerReviewFields,
  toggleCustomerRating,
  readCustomerReview,
  CUSTOMER_FEEDBACK_MAX_LENGTH,
} from "../src/utils/customerReview";
import { SignatureModal } from "../src/components/JobDetail/SignatureModal";
import { SignatureSection } from "../src/components/JobDetail/SignatureSection";

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const DATA_URL = `data:image/png;base64,${PNG_B64}`;
const USER = { id: "uA", organizationId: "org1", role: "technician" };
const OWNER = { user_id: "uA", org_id: "org1" };

const realFetch = global.fetch;
function installFetch() {
  global.fetch = jest.fn(async (uri) => {
    if (String(uri).startsWith("file://") && mockFiles.has(String(uri))) {
      const size = Buffer.from(mockFiles.get(String(uri)), "base64").length;
      return { ok: true, blob: async () => ({ size, type: "image/png", uri }) };
    }
    throw new TypeError("Network request failed");
  });
}

let trees = [];
beforeEach(async () => {
  jest.clearAllMocks();
  mockFiles.clear();
  mockAlerts.length = 0;
  await AsyncStorage.clear();
  queryClient.clear();
  __resetQueueStoreForTests();
  __resetNetworkStateForTests();
  installFetch();
  jest.spyOn(Alert, "alert").mockImplementation((...a) => mockAlerts.push(a));
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user: USER });
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  while (trees.length) { const t = trees.pop(); try { act(() => t && t.unmount()); } catch {} }
  global.fetch = realFetch;
  jest.restoreAllMocks();
});

function mountHook(initialJob, offline) {
  const h = { job: initialJob };
  function H({ job }) { h.current = useSignatureCapture(job, h.fetchJobDetail, offline); return null; }
  h.fetchJobDetail = jest.fn(async () => {});
  let tree;
  act(() => { tree = renderer.create(<H job={initialJob} />); });
  trees.push(tree);
  h.setJob = (job) => act(() => tree.update(<H job={job} />));
  return h;
}

function sigHook({ isOnline = true, queue = jest.fn(async () => "q1"), job = { id: "j1" } } = {}) {
  const h = mountHook(job, { isOnline, queueSignatureUpload: queue });
  act(() => h.current.openSignatureModal("Pat"));
  return { h, queue };
}

const lastSignatureCall = () => v1.createSignature.mock.calls[v1.createSignature.mock.calls.length - 1];
const star = (tree, n) => tree.root.findByProps({ testID: `customer-rating-star-${n}` });

function mountModal(props = {}) {
  let tree;
  act(() => {
    tree = renderer.create(
      <SignatureModal visible customerName="Pat" savingSignature={false} onSignatureComplete={() => {}} onClose={() => {}} {...props} />,
    );
  });
  trees.push(tree);
  return tree;
}

describe("customer review normalization (SPEC.md contract)", () => {
  test("rating accepts only integers 1..5", () => {
    for (const n of [1, 2, 3, 4, 5]) expect(normalizeCustomerRating(n)).toBe(n);
    for (const bad of [0, 6, -1, 2.5, NaN, Infinity, null, undefined, true, {}, [], "", "abc", "3.5", "0", "9"]) {
      expect(normalizeCustomerRating(bad)).toBeNull();
    }
    expect(normalizeCustomerRating("4")).toBe(4);
  });
  test("feedback is trimmed, blank omitted, capped at 2000", () => {
    expect(CUSTOMER_FEEDBACK_MAX_LENGTH).toBe(2000);
    expect(normalizeCustomerFeedback("  Great job!  ")).toBe("Great job!");
    for (const blank of ["", "   ", "\n\t ", null, undefined, 5, {}]) expect(normalizeCustomerFeedback(blank)).toBeNull();
    const long = "a".repeat(2500);
    expect(normalizeCustomerFeedback(long)).toHaveLength(2000);
    expect(normalizeCustomerFeedback("  " + "b".repeat(2000) + "  ")).toHaveLength(2000);
  });
  test("fields: skipped review adds nothing; invalid values never sent", () => {
    expect(customerReviewFields()).toEqual({});
    expect(customerReviewFields({})).toEqual({});
    expect(customerReviewFields({ customerRating: null, customerFeedback: "   " })).toEqual({});
    expect(customerReviewFields({ customerRating: 7, customerFeedback: 0 })).toEqual({});
    expect(customerReviewFields({ customerRating: 3 })).toEqual({ customerRating: 3 });
    expect(customerReviewFields({ customerFeedback: " ok " })).toEqual({ customerFeedback: "ok" });
    expect(customerReviewFields({ customerRating: 5, customerFeedback: " Nice " })).toEqual({ customerRating: 5, customerFeedback: "Nice" });
  });
  test("star toggle: tap selects, tapping the selected star clears", () => {
    expect(toggleCustomerRating(null, 3)).toBe(3);
    expect(toggleCustomerRating(3, 3)).toBeNull();
    expect(toggleCustomerRating(3, 5)).toBe(5);
    expect(toggleCustomerRating(2, 9)).toBe(2);
  });
  test("readCustomerReview reads camelCase or snake_case and ignores junk", () => {
    expect(readCustomerReview({ customerRating: 4, customerFeedback: "Good" })).toEqual({ rating: 4, feedback: "Good" });
    expect(readCustomerReview({ customer_rating: 2, customer_feedback: " Ok " })).toEqual({ rating: 2, feedback: "Ok" });
    expect(readCustomerReview({ customerRating: 8, customerFeedback: "  " })).toEqual({ rating: null, feedback: null });
    expect(readCustomerReview(null)).toEqual({ rating: null, feedback: null });
  });
});

describe("POST /v1/jobs/:jobId/signatures request body", () => {
  function apiWithCapture() {
    const calls = [];
    const request = jest.fn(async (path, init) => {
      calls.push({ path, init, body: init.body ? JSON.parse(init.body) : undefined });
      return { ok: true, status: 201, text: async () => "{}", headers: { get: () => null } };
    });
    return { api: createV1Api(request), calls };
  }
  test("signature only: body has no customerRating / customerFeedback keys", async () => {
    const { api, calls } = apiWithCapture();
    await api.createSignature("j1", { storage_key: "org/s.png", signer_name: "Pat" });
    expect(calls[0].path).toBe("/v1/jobs/j1/signatures");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].body).toEqual({ storage_key: "org/s.png", signer_name: "Pat" });
  });
  test("rating + feedback are sent with the exact field names", async () => {
    const { api, calls } = apiWithCapture();
    await api.createSignature("j1", { storage_key: "org/s.png", signer_name: "Pat", customerRating: 4, customerFeedback: "  On time  " });
    expect(calls[0].body).toEqual({ storage_key: "org/s.png", signer_name: "Pat", customerRating: 4, customerFeedback: "On time" });
  });
  test("out-of-range rating, nulls and whitespace-only feedback are left out", async () => {
    const { api, calls } = apiWithCapture();
    await api.createSignature("j1", { storage_key: "org/s.png", signer_name: "Pat", customerRating: 6, customerFeedback: "   " });
    await api.createSignature("j1", { storage_key: "org/s.png", signer_name: "Pat", customerRating: null, customerFeedback: null });
    await api.createSignature("j1", { storage_key: "org/s.png", signer_name: "Pat", customerRating: 0 });
    for (const c of calls) expect(c.body).toEqual({ storage_key: "org/s.png", signer_name: "Pat" });
  });
  test("feedback longer than 2000 chars is capped", async () => {
    const { api, calls } = apiWithCapture();
    await api.createSignature("j1", { storage_key: "org/s.png", customerFeedback: "x".repeat(2100) });
    expect(calls[0].body.customerFeedback).toHaveLength(2000);
  });
});

describe("signature step hook: online save", () => {
  test("signature alone omits customerRating and customerFeedback", async () => {
    const { h } = sigHook();
    expect(h.current.showSignatureModal).toBe(true);
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(v1.createSignature).toHaveBeenCalledWith("j1", { storage_key: "org/s.png", signer_name: "Pat" });
    expect(lastSignatureCall()[1]).not.toHaveProperty("customerRating");
    expect(lastSignatureCall()[1]).not.toHaveProperty("customerFeedback");
  });

  test("star selection, change, and toggle-off deselection", () => {
    const { h } = sigHook();
    expect(h.current.customerRating).toBeNull();
    act(() => h.current.setCustomerRating(4));
    expect(h.current.customerRating).toBe(4);
    act(() => h.current.setCustomerRating(2));
    expect(h.current.customerRating).toBe(2);
    act(() => h.current.setCustomerRating(2));
    expect(h.current.customerRating).toBeNull();
  });

  test("out-of-range star values are ignored and never sent", async () => {
    const { h } = sigHook();
    act(() => h.current.setCustomerRating(3));
    for (const bad of [0, 6, 2.5, "x", null]) act(() => h.current.setCustomerRating(bad));
    expect(h.current.customerRating).toBe(3);
    act(() => h.current.setCustomerRating(3));
    act(() => h.current.setCustomerRating(7));
    expect(h.current.customerRating).toBeNull();
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(lastSignatureCall()[1]).not.toHaveProperty("customerRating");
  });

  test("rating only is sent as customerRating", async () => {
    const { h } = sigHook();
    act(() => h.current.setCustomerRating(5));
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(lastSignatureCall()[1]).toEqual({ storage_key: "org/s.png", signer_name: "Pat", customerRating: 5 });
  });

  test("feedback is trimmed; whitespace-only feedback is omitted", async () => {
    let s = sigHook();
    act(() => s.h.current.setCustomerFeedback("   \n  "));
    await act(async () => { await s.h.current.handleSignature(DATA_URL); });
    expect(lastSignatureCall()[1]).toEqual({ storage_key: "org/s.png", signer_name: "Pat" });

    s = sigHook();
    act(() => s.h.current.setCustomerFeedback("  Very friendly driver  "));
    await act(async () => { await s.h.current.handleSignature(DATA_URL); });
    expect(lastSignatureCall()[1]).toEqual({ storage_key: "org/s.png", signer_name: "Pat", customerFeedback: "Very friendly driver" });
  });

  test("feedback is capped at 2000 characters", async () => {
    const { h } = sigHook();
    act(() => h.current.setCustomerFeedback("z".repeat(2300)));
    expect(h.current.customerFeedback).toHaveLength(2000);
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(lastSignatureCall()[1].customerFeedback).toHaveLength(2000);
  });

  test("combined rating + feedback are sent on the signature", async () => {
    const { h } = sigHook();
    act(() => h.current.setCustomerRating(4));
    act(() => h.current.setCustomerFeedback("Great service"));
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(v1.createSignature).toHaveBeenCalledWith("j1", {
      storage_key: "org/s.png", signer_name: "Pat", customerRating: 4, customerFeedback: "Great service",
    });
  });
});

describe("state reset", () => {
  test("reset after a successful submission", async () => {
    const { h } = sigHook();
    act(() => h.current.setCustomerRating(5));
    act(() => h.current.setCustomerFeedback("Thanks"));
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(h.current.showSignatureModal).toBe(false);
    expect(h.current.customerRating).toBeNull();
    expect(h.current.customerFeedback).toBe("");
    // next signature starts clean
    act(() => h.current.openSignatureModal("Pat"));
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(lastSignatureCall()[1]).toEqual({ storage_key: "org/s.png", signer_name: "Pat" });
  });

  test("reset when the modal is closed without saving", async () => {
    const { h } = sigHook();
    act(() => h.current.setCustomerRating(1));
    act(() => h.current.setCustomerFeedback("draft"));
    act(() => h.current.closeSignatureModal());
    expect(h.current.showSignatureModal).toBe(false);
    expect(h.current.customerRating).toBeNull();
    expect(h.current.customerFeedback).toBe("");
  });

  test("a failed save keeps the review so the customer can retry", async () => {
    v1.createSignature.mockImplementationOnce(async () => ({ ok: false, status: 409, data: {} }));
    const { h } = sigHook();
    act(() => h.current.setCustomerRating(3));
    act(() => h.current.setCustomerFeedback("retry me"));
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(h.current.showSignatureModal).toBe(true);
    expect(h.current.customerRating).toBe(3);
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(lastSignatureCall()[1]).toEqual({ storage_key: "org/s.png", signer_name: "Pat", customerRating: 3, customerFeedback: "retry me" });
  });

  test("reset when the active job id changes", () => {
    const { h } = sigHook();
    act(() => h.current.setCustomerRating(2));
    act(() => h.current.setCustomerFeedback("job one"));
    h.setJob({ id: "j2" });
    expect(h.current.showSignatureModal).toBe(false);
    expect(h.current.customerRating).toBeNull();
    expect(h.current.customerFeedback).toBe("");
    expect(h.current.customerName).toBe("");
  });
});

describe("offline signature queue preserves the review", () => {
  test("queueSignatureOffline stores valid review fields and drops invalid ones", async () => {
    const queue = jest.fn(async () => "q1");
    await queueSignatureOffline(queue, { jobId: "j1", dataUrl: DATA_URL, signerName: "Pat", review: { customerRating: 4, customerFeedback: " Nice " } });
    expect(queue).toHaveBeenLastCalledWith({ jobId: "j1", dataUrl: DATA_URL, signer_name: "Pat", customerRating: 4, customerFeedback: "Nice" });
    await queueSignatureOffline(queue, { jobId: "j1", dataUrl: DATA_URL, signerName: "Pat", review: { customerRating: 9, customerFeedback: "  " } });
    expect(queue).toHaveBeenLastCalledWith({ jobId: "j1", dataUrl: DATA_URL, signer_name: "Pat" });
    await queueSignatureOffline(queue, { jobId: "j1", dataUrl: DATA_URL, signerName: "Pat" });
    expect(queue).toHaveBeenLastCalledWith({ jobId: "j1", dataUrl: DATA_URL, signer_name: "Pat" });
  });

  test("known offline: review is queued with the signature and state resets", async () => {
    const { h, queue } = sigHook({ isOnline: false });
    act(() => h.current.setCustomerRating(5));
    act(() => h.current.setCustomerFeedback("  Offline feedback "));
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(queue).toHaveBeenCalledWith({ jobId: "j1", dataUrl: DATA_URL, signer_name: "Pat", customerRating: 5, customerFeedback: "Offline feedback" });
    expect(v1.createSignature).not.toHaveBeenCalled();
    expect(h.current.customerRating).toBeNull();
    expect(h.current.customerFeedback).toBe("");
  });

  test("network failure mid-save: review rides along into the queue", async () => {
    v1.uploadJobFile.mockImplementationOnce(async () => { throw new TypeError("Network request failed"); });
    const { h, queue } = sigHook();
    act(() => h.current.setCustomerRating(2));
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(queue).toHaveBeenCalledWith(expect.objectContaining({ jobId: "j1", signer_name: "Pat", customerRating: 2 }));
    expect(queue.mock.calls[0][0]).not.toHaveProperty("customerFeedback");
  });

  test("signature-only offline queue item is unchanged", async () => {
    const { h, queue } = sigHook({ isOnline: false });
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(queue).toHaveBeenCalledWith({ jobId: "j1", dataUrl: DATA_URL, signer_name: "Pat" });
  });

  function drainDeps() {
    return {
      now: () => Date.now(),
      prepareSignature: async (data) => {
        if (data.uri && !/^data:/i.test(data.uri) && (await signatureFileExists(data.uri))) return data.uri;
        const raw = data.dataUrl || data.base64 || data.uri;
        if (!raw) throw new LocalFileError("missing");
        const f = await writeSignatureFile(raw);
        data.uri = f.uri;
        data.signatureFileOwned = true;
        return f.uri;
      },
      readBlob: async (data) => blobFromFileUri(data.uri),
      put: jest.fn(async () => ({ ok: true, status: 200 })),
    };
  }

  test("reconnect drain sends the queued customerRating and customerFeedback", async () => {
    const ops = [createOperation({ type: "signature_upload", data: { jobId: "j1", dataUrl: DATA_URL, signer_name: "Pat", customerRating: 4, customerFeedback: "Synced later" } }, Date.now(), OWNER)];
    const r = await processQueue({ ops, api: v1, deps: drainDeps(), session: OWNER });
    expect(r.done).toHaveLength(1);
    expect(v1.createSignature).toHaveBeenCalledWith("j1", expect.objectContaining({
      storage_key: "org/s.png", signer_name: "Pat", customerRating: 4, customerFeedback: "Synced later",
    }), expect.anything());
  });

  test("drain of a legacy / signature-only queued item sends no review keys; bad stored values dropped", async () => {
    const ops = [
      createOperation({ type: "signature_upload", data: { jobId: "j1", dataUrl: DATA_URL, signer_name: "A" } }, Date.now(), OWNER),
      createOperation({ type: "signature_upload", data: { jobId: "j2", dataUrl: DATA_URL, signer_name: "B", customerRating: 12, customerFeedback: "   " } }, Date.now(), OWNER),
    ];
    const r = await processQueue({ ops, api: v1, deps: drainDeps(), session: OWNER });
    expect(r.done).toHaveLength(2);
    for (const call of v1.createSignature.mock.calls) {
      expect(call[1]).not.toHaveProperty("customerRating");
      expect(call[1]).not.toHaveProperty("customerFeedback");
    }
  });

  test("end to end: offline capture -> queue item -> drain keeps the review", async () => {
    const queued = [];
    const { h } = sigHook({ isOnline: false, queue: jest.fn(async (d) => { queued.push(d); return "q"; }) });
    act(() => h.current.setCustomerRating(1));
    act(() => h.current.setCustomerFeedback("Late but polite"));
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    const ops = queued.map((d) => createOperation({ type: "signature_upload", data: d }, Date.now(), OWNER));
    // survives JSON persistence
    const persisted = JSON.parse(JSON.stringify(ops));
    const r = await processQueue({ ops: persisted, api: v1, deps: drainDeps(), session: OWNER });
    expect(r.done).toHaveLength(1);
    expect(v1.createSignature.mock.calls[0][1]).toMatchObject({ customerRating: 1, customerFeedback: "Late but polite" });
  });
});

describe("SignatureModal UI", () => {
  test("shows optional review: 5 accessible star buttons and a 2000-char multiline feedback input", () => {
    const tree = mountModal({ onCustomerRatingChange: () => {}, onCustomerFeedbackChange: () => {} });
    expect(tree.root.findByProps({ testID: "customer-review" })).toBeTruthy();
    for (const n of [1, 2, 3, 4, 5]) {
      const s = star(tree, n);
      expect(s.props.accessibilityRole).toBe("button");
      expect(s.props.accessibilityLabel).toBe(`${n} star${n === 1 ? "" : "s"}`);
    }
    const input = tree.root.findByProps({ testID: "customer-feedback-input" });
    expect(input.props.multiline).toBe(true);
    expect(input.props.maxLength).toBe(2000);
    expect(tree.root.findByProps({ testID: "customer-rating-summary" }).props.children).toBe("No rating selected");
  });

  test("star taps report the star; selected stars are filled; tapping again is the caller's toggle", () => {
    const onRate = jest.fn();
    const tree = mountModal({ customerRating: 3, onCustomerRatingChange: onRate, onCustomerFeedbackChange: () => {} });
    act(() => star(tree, 3).props.onPress());
    act(() => star(tree, 5).props.onPress());
    expect(onRate.mock.calls).toEqual([[3], [5]]);
    expect(star(tree, 3).props.accessibilityState.selected).toBe(true);
    expect(star(tree, 4).props.accessibilityState.selected).toBe(false);
    const glyph = (n) => star(tree, n).findAllByType(require("react-native").Text)[0].props.children;
    expect([1, 2, 3, 4, 5].map(glyph)).toEqual(["\u2605", "\u2605", "\u2605", "\u2606", "\u2606"]);
  });

  test("feedback typing is forwarded; signature-only modal still renders the pad", () => {
    const onFeedback = jest.fn();
    const tree = mountModal({ onCustomerFeedbackChange: onFeedback });
    const input = tree.root.findByProps({ testID: "customer-feedback-input" });
    act(() => input.props.onChangeText("Hello"));
    expect(onFeedback).toHaveBeenCalledWith("Hello");
    const SignaturePad = require("../src/components/SignaturePad").default;
    expect(tree.root.findAllByType(SignaturePad)).toHaveLength(1);
    expect(tree.root.findAllByType(TextInput).length).toBeGreaterThanOrEqual(2);
  });

  test("review sits above the signature pad and the modal keeps its GestureHandlerRootView", () => {
    const fs = require("fs");
    const src = fs.readFileSync(require("path").join(__dirname, "..", "src/components/JobDetail/SignatureModal.jsx"), "utf8");
    expect(src.indexOf('testID="customer-review"')).toBeLessThan(src.indexOf("<SignaturePad"));
    expect(src).toMatch(/<GestureHandlerRootView/);
    expect(src).toMatch(/keyboardShouldPersistTaps="handled"/);
  });
});

describe("SignatureSection shows a saved review", () => {
  function mountSection(signatures) {
    let tree;
    act(() => { tree = renderer.create(<SignatureSection signatures={signatures} onGetSignature={() => {}} />); });
    trees.push(tree);
    return tree;
  }
  const texts = (tree) => tree.root.findAllByType(require("react-native").Text).map((t) => [].concat(t.props.children).join(""));
  test("rating and feedback render when the API returns them", () => {
    const tree = mountSection([{ id: "s1", signer_name: "Pat", signed_at: "2026-12-19T10:00:00Z", signature_url: "https://x.invalid/s.png", customerRating: 4, customerFeedback: "Great" }]);
    expect(tree.root.findByProps({ testID: "signature-customer-rating" })).toBeTruthy();
    expect(texts(tree)).toContain("  4/5");
    expect(tree.root.findByProps({ testID: "signature-customer-feedback" }).props.children).toBe("\u201cGreat\u201d");
  });
  test("nothing extra renders when there is no review", () => {
    const tree = mountSection([{ id: "s1", signer_name: "Pat", signed_at: "2026-12-19T10:00:00Z", signature_url: "https://x.invalid/s.png" }]);
    expect(tree.root.findAllByProps({ testID: "signature-customer-review" })).toHaveLength(0);
  });
});
