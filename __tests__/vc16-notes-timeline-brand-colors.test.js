// vc16 items 3 and 4 (Bryan, Dec 21, 2026).
// Item 3: a job note saved from the Notes section shows in the Activity Timeline right away ("Note added"),
// and appears exactly once when the server also lists that note (same id, note_<id> / job_note_<id>, or a
// note id in metadata / data). Server note events of any name render as "Note Added".
// Item 4: job screen brand colors. Signature + Add Services purple -> GPO Plus red (#DC2626); off-brand light
// greens -> Blend teal (#287A71 / #1F635B); Take Before Photo stays red.
jest.setTimeout(30000);
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ id: "job-1" }),
  Redirect: () => null,
}));
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });

const mockState = { job: {}, lines: [], attachments: [], me: null, notes: [], activities: [], signatures: [], noteFails: false };
const mockRequests = [];
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const request = async (p, init) => {
    const path = String(p).split("?")[0];
    const method = (init && init.method) || "GET";
    mockRequests.push({ path, method });
    let status = 200;
    let body;
    if (path === "/v1/me") body = mockState.me || { id: "u-tech", role: "Technician", permissions: [] };
    else if (path === "/v1/jobs/job-1" && method === "GET") {
      body = { ...mockState.job, line_items: mockState.lines, attachments: mockState.attachments, signature: mockState.signatures[0] || undefined };
    } else if (path === "/v1/jobs/job-1/notes" && method === "GET") {
      body = { success: true, notes: mockState.notes, total: mockState.notes.length, limit: 20, offset: 0, order: "newest_first" };
    } else if (path === "/v1/jobs/job-1/notes" && method === "POST") {
      if (mockState.noteFails) { status = 500; body = { error: "RAW SERVER TEXT" }; }
      else {
        const sent = JSON.parse(init.body);
        const n = { id: "n-new", job_id: "job-1", author_id: "u-tech", author_name: "Dana Driver", text: sent.text || "", created_at: "2026-12-21T17:30:00.000Z", attachments: [] };
        mockState.notes = [n, ...mockState.notes];
        status = 201;
        body = { success: true, note: n };
      }
    } else if (path === "/v1/jobs/job-1/activity-log") {
      body = { activities: mockState.activities, total: mockState.activities.length };
    } else if (/line-items$/.test(path)) body = { line_items: mockState.lines };
    else if (path === "/v1/work-sessions") body = { isClockedIn: true, status: "clocked_in" };
    else body = { items: [], data: [], activities: [], notes: [], total: 0 };
    const text = JSON.stringify(body);
    return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => JSON.parse(text), headers: { get: () => null } };
  };
  return { ...actual, v1: actual.createV1Api(request) };
});

const React = require("react");
const fs = require("fs");
const path = require("path");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { Alert } = require("react-native");
const { BLEND } = require("../src/constants/brand");
const tl = require("../src/utils/jobTimeline");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

const baseJob = (extra = {}) => ({
  id: "job-1",
  status: "in_progress",
  job_type: "service",
  title: "Cooler restock",
  client_name: "Store",
  assignee_ids: ["u-tech"],
  actual_start: "2026-12-20T17:00:00.000Z",
  checklist: { items: [{ id: "c1", title: "Wipe cooler glass", completed: false }] },
  ...extra,
});

function signIn(role = "Technician") {
  const { useAuthStore } = require("../src/utils/auth/store");
  mockState.me = { id: "u-tech", role, permissions: ["job.update"] };
  useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id: "u-tech", role, organizationId: "o1", permissions: ["job.update"] } });
}
const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const nodeText = (n) => { const o = []; const w = (x) => { if (x == null) return; if (typeof x === "string" || typeof x === "number") o.push(String(x)); else if (Array.isArray(x)) x.forEach(w); else w(x.children); }; w(n); return o.join(""); };
const texts = (tree) => nodeText(tree.toJSON());
const byId = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");
const pressable = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.props.onPress === "function")[0];
async function press(tree, id) { const n = pressable(tree, id); if (!n) throw new Error("no pressable " + id); await act(async () => { n.props.onPress(); }); await settle(); }
async function type(tree, id, text) { const n = byId(tree, id)[0]; if (!n) throw new Error("missing " + id); await act(async () => { n.props.onChangeText(text); }); await settle(); }
const count = (hay, needle) => hay.split(needle).length - 1;
const activityLogGets = () => mockRequests.filter((r) => r.path === "/v1/jobs/job-1/activity-log");

async function expandTimeline(tree) {
  const label = tree.root.findAll((n) => n.type === "Text" && nodeText(n) === "Activity Timeline")[0];
  if (!label) throw new Error("no Activity Timeline");
  let n = label;
  while (n && typeof n.props.onPress !== "function") n = n.parent;
  if (!n) throw new Error("timeline header not pressable");
  await act(async () => { n.props.onPress(); });
  await settle();
}
let trees = [];
async function renderJob() {
  const Screen = require("../src/app/(tabs)/job/[id]").default;
  const QC = require("@tanstack/react-query");
  const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  let tree;
  await act(async () => { tree = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen))); });
  await settle();
  trees.push([tree, client]);
  return tree;
}

beforeEach(() => {
  mockRequests.length = 0;
  mockState.job = baseJob();
  mockState.lines = [];
  mockState.attachments = [];
  mockState.notes = [];
  mockState.activities = [{ id: "job_job-1_created", activityType: "created", description: "Job created", at: "2026-12-20T16:00:00.000Z", actor_name: "" }];
  mockState.signatures = [];
  mockState.noteFails = false;
  signIn();
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  for (const [t, c] of trees) { await act(async () => { try { t.unmount(); } catch {} }); if (c) c.clear(); }
  trees = [];
  jest.restoreAllMocks();
});

describe("vc16 item 3: notes in the Activity Timeline", () => {
  test("note type names all map to note_added (Note Added)", () => {
    for (const t of ["note", "activity_note", "note_created", "note_added", "job_note", "job_note_added", "note_updated"]) {
      expect(tl.toTimelineItem({ id: "x", activityType: t, at: "2026-12-21T17:00:00.000Z" }).activity_type).toBe("note_added");
      expect(tl.isNoteTimelineType(t)).toBe(true);
    }
    expect(tl.toTimelineItem({ id: "y", type: "job_note" }).activity_description).toBe("Note added");
    expect(tl.toTimelineItem({ id: "z", activityType: "photo_uploaded" }).activity_type).toBe("photo_captured");
  });

  test("jobNoteTimelineEntry: stable id job_note_<noteId>, text excerpt, attachment-only fallback", () => {
    const e = tl.jobNoteTimelineEntry({ id: "n1", text: "  Gate code 4411  ", attachments: [], created_at: "2026-12-21T17:30:00.000Z", author_name: "Dana Driver" });
    expect(e).toMatchObject({ id: "job_note_n1", activityType: "note_added", description: "Note added: Gate code 4411", at: "2026-12-21T17:30:00.000Z", actor_name: "Dana Driver", metadata: { noteId: "n1" } });
    expect(tl.jobNoteTimelineEntry({ id: "n2", text: "", attachments: [{ id: "a" }] }).description).toBe("Note added (1 attachment)");
    expect(tl.jobNoteTimelineEntry({ id: "n3", text: "x".repeat(300), attachments: [] }).description.length).toBeLessThanOrEqual("Note added: ".length + 140);
    expect(tl.jobNoteTimelineEntry(null)).toBeNull();
  });

  test("timelineNoteIdOf reads the note id from id prefixes and metadata / data", () => {
    expect(tl.timelineNoteIdOf({ id: "job_note_n1", activity_type: "note_added" })).toBe("n1");
    expect(tl.timelineNoteIdOf({ id: "note_n1", activityType: "note" })).toBe("n1");
    expect(tl.timelineNoteIdOf({ id: "act_77", activityType: "job_note_added", metadata: { note_id: "n1" } })).toBe("n1");
    expect(tl.timelineNoteIdOf({ id: "act_78", type: "note_created", data: { noteId: "n2" } })).toBe("n2");
    expect(tl.timelineNoteIdOf({ id: "photo_1", activityType: "photo_uploaded" })).toBeNull();
  });

  test("saving a note on the job screen adds it to the Activity Timeline immediately and re-reads the activity log", async () => {
    const tree = await renderJob();
    await expandTimeline(tree);
    expect(texts(tree)).not.toContain("Note added: Cooler door was open");
    const readsBefore = activityLogGets().length;
    await type(tree, "job-note-input", "Cooler door was open");
    await press(tree, "job-note-submit");
    expect(mockRequests.some((r) => r.path === "/v1/jobs/job-1/notes" && r.method === "POST")).toBe(true);
    expect(activityLogGets().length).toBeGreaterThan(readsBefore);
    expect(count(texts(tree), "Note added: Cooler door was open")).toBe(1);
    expect(texts(tree)).toContain("Note Added");
  });

  test.each([
    ["same id job_note_<id>", { id: "job_note_n-new", activityType: "job_note_added", description: "Note added: Cooler door was open" }],
    ["note_<id>", { id: "note_n-new", activityType: "note", description: "Note added: Cooler door was open" }],
    ["metadata.noteId", { id: "act_900", activityType: "note_created", description: "Note added: Cooler door was open", metadata: { noteId: "n-new" } }],
    ["data.note_id", { id: "act_901", type: "note_added", description: "Note added: Cooler door was open", data: { note_id: "n-new" } }],
    ["API activity-log shape: top-level note_id, id = activity row id", { id: "6a3f0000000000000000abcd", activityType: "note_added", description: "Cooler door was open", note_id: "n-new", attachment_count: 0, photo_count: 0, video_count: 0 }],
  ])("no duplicate when the server lists the same note (%s)", async (_n, serverEntry) => {
    const tree = await renderJob();
    await type(tree, "job-note-input", "Cooler door was open");
    mockState.activities = [{ ...serverEntry, at: "2026-12-21T17:30:00.000Z", actor_name: "Dana Driver" }, ...mockState.activities];
    await press(tree, "job-note-submit");
    await expandTimeline(tree);
    if (_n.startsWith("API activity-log shape")) {
      // The server entry carries the note preview as its description; the local copy is dropped.
      expect(count(texts(tree), "Note added: Cooler door was open")).toBe(0);
      expect(count(texts(tree), "Note Added")).toBe(1);
      return;
    }
    expect(count(texts(tree), "Note added: Cooler door was open")).toBe(1);
  });

  test("a failed note save adds nothing to the timeline and shows no raw server text", async () => {
    mockState.noteFails = true;
    const tree = await renderJob();
    await type(tree, "job-note-input", "Will fail");
    await press(tree, "job-note-submit");
    await expandTimeline(tree);
    expect(texts(tree)).not.toContain("Note added: Will fail");
    expect(texts(tree)).not.toContain("RAW SERVER TEXT");
  });

  test("server note events already in the activity log render as Note Added", async () => {
    mockState.activities = [{ id: "55", activityType: "note", description: "Gate was locked", at: "2026-12-21T17:00:00.000Z", actor_name: "Dana Driver" }, ...mockState.activities];
    const tree = await renderJob();
    await expandTimeline(tree);
    expect(texts(tree)).toContain("Gate was locked");
    expect(texts(tree)).toContain("Note Added");
  });
});

describe("vc16 item 4: job screen brand colors", () => {
  const PURPLE = /#(7C3AED|8B5CF6|6D28D9|9333EA|A855F7|C4B5FD|DDD6FE|EDE9FE|F5F3FF|A78BFA|5B21B6)/i;
  const LIGHT_GREEN = /#(10B981|16A34A|22C55E|059669|4ADE80|34D399|15803D|047857|166534|DCFCE7|86EFAC|F0FDF4|BBF7D0|ECFDF5|D1FAE5|D1FAE5|A7F3D0)/i;
  const JOB_FILES = [
    "src/app/(tabs)/job/[id].jsx",
    ...fs.readdirSync(path.join(ROOT, "src/components/JobDetail")).filter((f) => f.endsWith(".jsx")).map((f) => "src/components/JobDetail/" + f),
    "src/components/SignaturePad.jsx",
    "src/utils/jobStatusActions.js",
    "src/hooks/useActivityLog.js",
  ];

  test("brand tokens are the company colors", () => {
    expect(BLEND.alert).toBe("#DC2626");
    expect(BLEND.primary).toBe("#287A71");
    expect(BLEND.primaryPressed).toBe("#1F635B");
  });

  test("no purple left on the Signature section/modal, SignaturePad-related job files, Add Services or the service picker", () => {
    for (const f of ["src/components/JobDetail/SignatureSection.jsx", "src/components/JobDetail/SignatureModal.jsx", "src/components/JobDetail/InventorySection.jsx", "src/components/JobDetail/ServicePickerModal.jsx"]) {
      expect(read(f)).not.toMatch(PURPLE);
    }
    expect(read("src/components/JobDetail/SignatureSection.jsx")).toContain("borderColor: BLEND.alert");
    expect(read("src/components/JobDetail/InventorySection.jsx")).toMatch(/backgroundColor: BLEND\.alert,[\s\S]{0,400}Add Services/);
  });

  test("no off-brand light green left in any job detail component", () => {
    const offenders = JOB_FILES.filter((f) => LIGHT_GREEN.test(read(f)));
    expect(offenders).toEqual([]);
  });

  test("Complete Job and Take After Photo use Blend teal; Take Before Photo stays red", () => {
    const actions = read("src/utils/jobStatusActions.js");
    expect(actions).toMatch(/label: "Complete Job",\s*color: BLEND\.primary/);
    const photo = read("src/components/JobDetail/PhotoSection.jsx");
    expect(photo).toContain("buttonColor={BLEND.primary}\n          buttonLabel=\"Take After\"".replace("\n", "\n")) ;
    expect(photo).toMatch(/buttonColor="#EF4444"\s*buttonLabel="Take Before"/);
    const sig = read("src/components/JobDetail/SignatureSection.jsx");
    expect(sig).toMatch(/backgroundColor: BLEND\.primary,[\s\S]{0,300}Signed/);
  });

  test("rendered job screen: Get Signature button is company red and Signed badge is Blend teal", async () => {
    mockState.signatures = [{ id: "s1", signer_name: "Sam Store", signed_at: "2026-12-21T17:00:00.000Z" }];
    const tree = await renderJob();
    const flat = (style) => Object.assign({}, ...[].concat(style || []).filter(Boolean));
    const get = byId(tree, "signature-capture")[0];
    expect(get).toBeDefined();
    expect(flat(get.props.style).backgroundColor).toBe("#DC2626");
    const signed = tree.root.findAll((n) => n.type === "Text" && nodeText(n) === "Signed")[0];
    expect(signed).toBeDefined();
    let badge = signed.parent;
    while (badge && flat(badge.props.style).backgroundColor === undefined) badge = badge.parent;
    expect(flat(badge.props.style).backgroundColor).toBe("#287A71");
  });
});
