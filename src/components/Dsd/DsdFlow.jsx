// DSD Scanner-first flows (stage only, behind feature_flags.dsd and the user's stock.* keys; see utils/dsdAccess.js).
//   load:    scan or search items -> review -> POST /v1/dsd/loads          (default warehouse -> own truck)
//   deliver: pick a job -> scan or search items -> review -> POST /v1/dsd/deliveries   (own truck -> job)
//   return:  pick a job -> scan or pick delivered items -> review -> POST /v1/dsd/returns (job -> own truck)
// Online only: never queued, blocked with a fixed message while offline. One Idempotency-Key per submission, reused
// on every retry of the same body (api/dsd.js createSubmissionKeys). Errors show fixed strings keyed on the code.
import { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, TextInput, TouchableOpacity } from "react-native";
import { router } from "expo-router";
import { v1 as defaultApi, isJobClosedStatus } from "@/api/v1";
import {
  addOrIncrementLine,
  buildDsdBody,
  createSubmissionKeys,
  describeDsdFailure,
  describeDsdReadFailure,
  DSD_MESSAGES,
  fetchAllReturnedMovements,
  isDsdJobId,
  parseDsdQuantity,
  removeLine,
  returnableLines,
  setLineQuantity,
  validateDsdLines,
} from "@/api/dsd";
import { useIsOffline } from "@/hooks/useNetworkState";
import { findActiveStartedJob } from "@/utils/removals";
import DsdRemoveFlow from "./DsdRemoveFlow";
import { Button, C, Card, Notice, Stepper } from "./ui";

export const DSD_FLOW_TEXT = Object.freeze({
  load: { title: "Load truck", hint: "Scan items as they go onto your truck from the warehouse.", submit: "Load truck", done: "Loaded onto your truck." },
  deliver: { title: "Deliver", hint: "Scan items as you deliver them to this stop.", submit: "Deliver", done: "Delivered. Finish the job (photo and signature) on the job screen." },
  remove: { title: "Remove", hint: "Scan or pick any item to remove from this stop.", submit: "Record Removal", done: "Item removal recorded." },
  return: { title: "Return", hint: "Scan items you pick up from this stop.", submit: "Return to truck", done: "Returned to your truck." },
});

export const RETURN_ITEM_NOT_ON_JOB = "That item wasn't delivered to this job.";
export const NO_RETURNABLE = "Nothing delivered to this job can be returned.";
export const NO_JOBS_TODAY = "No jobs for today.";
export const NO_JOBS = "No jobs to show.";

function jobLabel(job) {
  return job?.title || job?.client_name || "Job";
}

function JobPicker({ api, mode, onPick, autoSelectActive = true }) {
  const [showAll, setShowAll] = useState(false);
  const [jobs, setJobs] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    setJobs(null);
    setError(null);
    (async () => {
      try {
        const r = await api.listJobs({ date: showAll ? "all" : "today", limit: 50 });
        if (!live) return;
        if (!r.ok) {
          setError(describeDsdReadFailure(r));
          setJobs([]);
          return;
        }
        const list = (r.data.jobs || []).filter((j) => {
          const s = String(j?.status || "").toLowerCase();
          return mode === "deliver" || mode === "remove"
            ? !isJobClosedStatus(s)
            : s !== "cancelled" && s !== "canceled";
        });
        if (mode === "remove" && autoSelectActive && !showAll) {
          const active = findActiveStartedJob(list);
          if (active) {
            onPick(active, { autoSelected: true });
            return;
          }
        }
        setJobs(list);
      } catch {
        if (live) {
          setError(describeDsdReadFailure(null, { threw: true }));
          setJobs([]);
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [api, mode, showAll]);

  return (
    <Card testID="dsd-job-picker">
      <Text style={{ fontSize: 16, fontWeight: "600", color: C.text, marginBottom: 4 }}>Pick a job</Text>
      <Text style={{ fontSize: 13, color: C.muted, marginBottom: 12 }}>{showAll ? "All your jobs" : "Today's jobs"}</Text>
      <Notice message={error} />
      {jobs === null ? <Text style={{ color: C.muted }}>Loading...</Text> : null}
      {jobs !== null && jobs.length === 0 && !error ? (
        <Text testID="dsd-no-jobs" style={{ color: C.muted, marginBottom: 12 }}>{showAll ? NO_JOBS : NO_JOBS_TODAY}</Text>
      ) : null}
      {(jobs || []).map((j) => (
        <TouchableOpacity
          key={String(j.id)}
          testID={"dsd-job-" + j.id}
          onPress={() => onPick(j)}
          style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.border }}
        >
          <Text style={{ fontSize: 15, fontWeight: "600", color: C.text }}>{jobLabel(j)}</Text>
          {j.client_name && j.title ? <Text style={{ fontSize: 13, color: C.muted }}>{j.client_name}</Text> : null}
          {j.scheduled_start ? (
            <Text style={{ fontSize: 12, color: C.muted }}>
              {new Date(j.scheduled_start).toLocaleDateString()}{" "}
              {new Date(j.scheduled_start).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </Text>
          ) : null}
        </TouchableOpacity>
      ))}
      <Button
        testID="dsd-jobs-toggle"
        kind="secondary"
        style={{ marginTop: 12 }}
        label={showAll ? "Show today's jobs" : "Show all my jobs"}
        onPress={() => setShowAll((v) => !v)}
      />
    </Card>
  );
}

function LineRow({ line, onQty, onRemove }) {
  const [text, setText] = useState(String(line.quantity));
  useEffect(() => setText(String(line.quantity)), [line.quantity]);
  return (
    <View testID={"dsd-line-" + line.key} style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.border }}>
      <Text style={{ fontSize: 15, fontWeight: "600", color: C.text }}>{line.name || line.barcode || "Item"}</Text>
      {line.sku ? <Text style={{ fontSize: 12, color: C.muted }}>SKU {line.sku}</Text> : null}
      {Number.isInteger(line.max) ? <Text style={{ fontSize: 12, color: C.muted }}>Up to {line.max}</Text> : null}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 8 }}>
        <Stepper testID={"dsd-step-" + line.key} value={line.quantity} max={line.max} onChange={(q) => onQty(line.key, q)} />
        <TextInput
          testID={"dsd-qty-" + line.key}
          value={text}
          onChangeText={setText}
          onEndEditing={() => onQty(line.key, text)}
          onSubmitEditing={() => onQty(line.key, text)}
          keyboardType="number-pad"
          accessibilityLabel="Quantity"
          style={{ borderWidth: 1, borderColor: C.disabled, borderRadius: 8, width: 72, paddingHorizontal: 8, paddingVertical: 6, textAlign: "center" }}
        />
        <TouchableOpacity testID={"dsd-remove-" + line.key} accessibilityRole="button" onPress={() => onRemove(line.key)}>
          <Text style={{ color: C.danger, fontWeight: "600" }}>Remove</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

export default function DsdFlow({ mode, api = defaultApi, initialJob = null, onSelectJob }) {
  const text = DSD_FLOW_TEXT[mode];
  const needsJob = mode === "deliver" || mode === "return" || mode === "remove";
  const offline = useIsOffline();
  const keys = useRef(createSubmissionKeys());
  const busy = useRef(false);
  const [job, setJob] = useState(needsJob ? initialJob : null);
  const [step, setStep] = useState(needsJob ? (initialJob ? "lines" : "job") : "lines");
  const [manualJobPick, setManualJobPick] = useState(false);
  const [lines, setLines] = useState([]);
  const [scan, setScan] = useState("");
  const [search, setSearch] = useState("");
  const [results, setResults] = useState([]);
  const [returnables, setReturnables] = useState(null);
  // Return: null while the job's lines load, true when every page of already-returned movements was read, false
  // when that read failed (already-returned is unknown, never zero: Return stays blocked until a retry works).
  const [returnedKnown, setReturnedKnown] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [notice, setNotice] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(null);

  // Return: what was delivered to the picked job (and not yet returned).
  useEffect(() => {
    if (mode !== "return" || !job) return undefined;
    let live = true;
    setReturnables(null);
    setReturnedKnown(null);
    (async () => {
      try {
        const [d, li, back] = await Promise.all([
          api.listDeliveryLines(job.id),
          api.listLineItems(job.id),
          // Every page, not only the first (QA I-2).
          fetchAllReturnedMovements(({ limit, cursor }) =>
            api.dsdMovements({ jobId: job.id, type: "return", limit, ...(cursor ? { cursor } : {}) }),
          ),
        ]);
        if (!live) return;
        if (!d.ok || !li.ok) {
          setNotice(describeDsdReadFailure(!d.ok ? d : li));
          setReturnedKnown(false);
          setReturnables([]);
          return;
        }
        if (!back.ok) {
          setNotice(DSD_MESSAGES.RETURNED_UNKNOWN);
          setReturnedKnown(false);
          setReturnables([]);
          return;
        }
        setReturnedKnown(true);
        setReturnables(
          returnableLines({
            deliveryLines: d.data.lines || [],
            lineItems: li.data.line_items || li.data.lineItems || [],
            returned: back.movements,
          }),
        );
      } catch {
        if (live) {
          setNotice(DSD_MESSAGES.RETURNED_UNKNOWN);
          setReturnedKnown(false);
          setReturnables([]);
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [api, mode, job, reloadTick]);

  const retryReturnables = () => {
    setNotice(null);
    setReloadTick((t) => t + 1);
  };
  const returnBlocked = mode === "return" && returnedKnown !== true;

  const addItem = useCallback((item) => {
    setLines((prev) => addOrIncrementLine(prev, item));
    setNotice(null);
  }, []);

  const handleScan = async (raw) => {
    const code = String(raw || "").trim();
    setScan("");
    if (!code) return;
    if (mode === "return") {
      const list = returnables || [];
      const local = list.find((r) => r.barcode && r.barcode === code);
      if (local) return addItem(local);
    }
    try {
      const r = await api.lookupBarcode(code);
      if (r.ok && r.data && r.data.item) {
        if (mode === "return") {
          const hit = (returnables || []).find((x) => x.id === String(r.data.item.id));
          if (!hit) return setNotice(RETURN_ITEM_NOT_ON_JOB);
          return addItem(hit);
        }
        return addItem(r.data.item);
      }
      if (r.status === 404) return setNotice(DSD_MESSAGES.BARCODE_NOT_FOUND);
      return setNotice(describeDsdReadFailure(r) === DSD_MESSAGES.LOAD_FAILED ? DSD_MESSAGES.LOOKUP_FAILED : describeDsdReadFailure(r));
    } catch {
      return setNotice(offline ? DSD_MESSAGES.OFFLINE : DSD_MESSAGES.NETWORK);
    }
  };

  const runSearch = async () => {
    const term = search.trim();
    if (!term) return;
    try {
      const r = await api.searchInventory(term, 20);
      if (!r.ok) {
        setResults([]);
        return setNotice(describeDsdReadFailure(r));
      }
      setResults(Array.isArray(r.data.items) ? r.data.items : []);
      setNotice(null);
    } catch {
      setResults([]);
      setNotice(offline ? DSD_MESSAGES.OFFLINE : DSD_MESSAGES.NETWORK);
    }
  };

  const onQty = (key, value) => {
    const q = typeof value === "number" ? value : parseDsdQuantity(value);
    if (q === null) {
      setNotice(DSD_MESSAGES.BAD_QUANTITY);
      setLines((prev) => prev.slice()); // re-render the row with its last good value
      return;
    }
    setLines((prev) => setLineQuantity(prev, key, q));
  };

  const toReview = () => {
    const err = validateDsdLines(lines, { maxFor: (l) => l.max });
    if (err) return setNotice(DSD_MESSAGES[err]);
    setNotice(null);
    setStep("review");
  };

  const submit = async () => {
    if (busy.current) return;
    if (offline) return setNotice(DSD_MESSAGES.OFFLINE);
    if (needsJob && !job) return setNotice(DSD_MESSAGES.NO_JOB);
    // Security L-1: never submit a delivery or return for a job id that isn't 24 hex characters.
    if (needsJob && !isDsdJobId(job.id)) return setNotice(DSD_MESSAGES.INVALID_JOB_ID);
    // QA I-2: never submit a return while what's already been returned is unknown.
    if (returnBlocked) return setNotice(DSD_MESSAGES.RETURNED_UNKNOWN);
    const err = validateDsdLines(lines, { maxFor: (l) => l.max });
    if (err) return setNotice(DSD_MESSAGES[err]);
    let body;
    try {
      body = buildDsdBody(mode, { jobId: job?.id, lines });
    } catch (e) {
      return setNotice(e && e.code === "DSD_INVALID_JOB_ID" ? DSD_MESSAGES.INVALID_JOB_ID : DSD_MESSAGES.GENERIC);
    }
    const idempotencyKey = keys.current.keyFor(body);
    busy.current = true;
    setSubmitting(true);
    setNotice(null);
    try {
      const r = await api.dsdSubmit(mode, body, { idempotencyKey });
      if (r && r.ok) {
        keys.current.succeeded();
        const units = lines.reduce((n, l) => n + l.quantity, 0);
        setDone({ units, items: lines.length });
        setStep("done");
        return;
      }
      const f = describeDsdFailure(r, { mode });
      if (f.newKey) keys.current.conflict();
      setNotice(f.message);
    } catch {
      setNotice(offline ? DSD_MESSAGES.OFFLINE : describeDsdFailure(null, { mode, threw: true }).message);
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  };

  const restart = () => {
    keys.current = createSubmissionKeys();
    setLines([]);
    setResults([]);
    setSearch("");
    setNotice(null);
    setDone(null);
    setJob(null);
    setReturnables(null);
    setStep(needsJob ? "job" : "lines");
  };

  const offlineBanner = offline ? <Notice testID="dsd-offline" message={DSD_MESSAGES.OFFLINE} /> : null;

  if (step === "job") {
    return (
      <View testID={"dsd-flow-" + mode}>
        {offlineBanner}
        <Text style={{ fontSize: 14, color: C.muted, marginBottom: 12 }}>{text.hint}</Text>
        <JobPicker
          api={api}
          mode={mode}
          autoSelectActive={!manualJobPick}
          onPick={(j) => {
            setJob(j);
            setManualJobPick(false);
            if (typeof onSelectJob === "function") onSelectJob(j);
            setLines([]);
            setNotice(null);
            setStep("lines");
          }}
        />
      </View>
    );
  }

  if (mode === "remove" && job) {
    return (
      <DsdRemoveFlow
        job={job}
        api={api}
        onChangeJob={() => {
          setManualJobPick(true);
          setJob(null);
          if (typeof onSelectJob === "function") onSelectJob(null);
          setStep("job");
        }}
      />
    );
  }

  if (step === "done") {
    return (
      <View testID={"dsd-flow-" + mode}>
        <Card testID="dsd-done">
          <Notice tone="ok" testID="dsd-success" message={text.done} />
          <Text style={{ color: C.text, marginBottom: 12 }}>
            {done ? done.items + (done.items === 1 ? " item, " : " items, ") + done.units + (done.units === 1 ? " unit" : " units") : ""}
          </Text>
          {mode === "deliver" && job ? (
            <Button testID="dsd-open-job" kind="secondary" style={{ marginBottom: 8 }} label="Open job" onPress={() => router.push("/(tabs)/job/" + encodeURIComponent(String(job.id)))} />
          ) : null}
          <Button testID="dsd-again" label="Start another" onPress={restart} />
        </Card>
      </View>
    );
  }

  const jobHeader = job ? (
    <Card>
      <Text style={{ fontSize: 12, color: C.muted }}>{mode === "deliver" ? "Delivering to" : "Returning from"}</Text>
      <Text testID="dsd-job-title" style={{ fontSize: 16, fontWeight: "600", color: C.text }}>{jobLabel(job)}</Text>
      {step === "lines" ? (
        <TouchableOpacity
          testID="dsd-change-job"
          onPress={() => {
            setManualJobPick(true);
            setJob(null);
            if (typeof onSelectJob === "function") onSelectJob(null);
            setLines([]);
            setStep("job");
          }}
        >
          <Text style={{ color: C.blue, marginTop: 6 }}>Change job</Text>
        </TouchableOpacity>
      ) : null}
    </Card>
  ) : null;

  if (step === "review") {
    return (
      <View testID={"dsd-flow-" + mode}>
        {offlineBanner}
        <Notice message={notice} />
        {jobHeader}
        <Card testID="dsd-review">
          <Text style={{ fontSize: 16, fontWeight: "600", color: C.text, marginBottom: 8 }}>Review</Text>
          {lines.map((l) => (
            <View key={l.key} style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 6 }}>
              <Text style={{ color: C.text, flex: 1 }}>{l.name || l.barcode || "Item"}</Text>
              <Text testID={"dsd-review-qty-" + l.key} style={{ color: C.text, fontWeight: "600" }}>{"x" + l.quantity}</Text>
            </View>
          ))}
          <Button
            testID="dsd-submit"
            style={{ marginTop: 12 }}
            label={submitting ? "Sending..." : text.submit}
            disabled={submitting || offline || returnBlocked}
            onPress={submit}
          />
          <Button testID="dsd-edit" kind="secondary" style={{ marginTop: 8 }} label="Back to list" disabled={submitting} onPress={() => setStep("lines")} />
        </Card>
      </View>
    );
  }

  // step === "lines"
  return (
    <View testID={"dsd-flow-" + mode}>
      {offlineBanner}
      <Notice message={notice} />
      {jobHeader}
      <Card>
        <Text style={{ fontSize: 14, color: C.muted, marginBottom: 8 }}>{text.hint}</Text>
        <TextInput
          testID="dsd-scan-input"
          value={scan}
          onChangeText={setScan}
          onSubmitEditing={() => handleScan(scan)}
          placeholder="Scan barcode or type it..."
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="done"
          blurOnSubmit={false}
          style={{ borderWidth: 1, borderColor: C.disabled, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, marginBottom: 8 }}
        />
        <Button testID="dsd-scan-add" label="Add" disabled={!scan.trim()} onPress={() => handleScan(scan)} />
      </Card>

      {mode === "return" ? (
        <Card testID="dsd-returnables">
          <Text style={{ fontSize: 16, fontWeight: "600", color: C.text, marginBottom: 8 }}>Delivered to this job</Text>
          {returnables === null ? <Text style={{ color: C.muted }}>Loading...</Text> : null}
          {returnables !== null && returnables.length === 0 && !returnBlocked ? <Text style={{ color: C.muted }}>{NO_RETURNABLE}</Text> : null}
          {returnables !== null && returnBlocked ? (
            <Button testID="dsd-returnables-retry" kind="secondary" style={{ marginTop: 8 }} label="Try again" onPress={retryReturnables} />
          ) : null}
          {(returnables || []).map((r) => (
            <TouchableOpacity key={r.id} testID={"dsd-returnable-" + r.id} onPress={() => addItem(r)} style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.border }}>
              <Text style={{ color: C.text, fontWeight: "600" }}>{r.name || "Item"}</Text>
              <Text style={{ color: C.muted, fontSize: 12 }}>{"Up to " + r.max}</Text>
            </TouchableOpacity>
          ))}
        </Card>
      ) : (
        <Card testID="dsd-search">
          <Text style={{ fontSize: 16, fontWeight: "600", color: C.text, marginBottom: 8 }}>Search by name or SKU</Text>
          <TextInput
            testID="dsd-search-input"
            value={search}
            onChangeText={setSearch}
            onSubmitEditing={runSearch}
            placeholder="Item name or SKU"
            returnKeyType="search"
            style={{ borderWidth: 1, borderColor: C.disabled, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, marginBottom: 8 }}
          />
          <Button testID="dsd-search-go" kind="secondary" label="Search" disabled={!search.trim()} onPress={runSearch} />
          {results.map((it) => (
            <TouchableOpacity key={String(it.id)} testID={"dsd-result-" + it.id} onPress={() => addItem(it)} style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.border }}>
              <Text style={{ color: C.text, fontWeight: "600" }}>{it.name || "Item"}</Text>
              {it.sku ? <Text style={{ color: C.muted, fontSize: 12 }}>SKU {it.sku}</Text> : null}
            </TouchableOpacity>
          ))}
        </Card>
      )}

      <Card testID="dsd-lines">
        <Text style={{ fontSize: 16, fontWeight: "600", color: C.text, marginBottom: 4 }}>
          {"Items (" + lines.length + ")"}
        </Text>
        {lines.length === 0 ? <Text style={{ color: C.muted }}>Nothing scanned yet.</Text> : null}
        {lines.map((l) => (
          <LineRow key={l.key} line={l} onQty={onQty} onRemove={(k) => setLines((prev) => removeLine(prev, k))} />
        ))}
        <Button testID="dsd-review-go" style={{ marginTop: 12 }} label="Review" disabled={lines.length === 0 || returnBlocked} onPress={toReview} />
      </Card>
    </View>
  );
}
