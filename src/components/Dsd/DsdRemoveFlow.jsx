// DSD Scanner Remove mode (Stage contract 1.2.13):
//   auto-selected active started job (or picked job) -> scan/search/pick ANY item (shelf stock or delivery)
//   -> quantity + reason (5 chips, note required for Other) + optional live-camera dispute photo
//   -> online-only POST /v1/jobs/:jobId/removals with Idempotency-Key.
// Never uses offline queue. Never uses photo-library chooser (MQA-25) or allowsEditing: true (MQA-13).
import { useCallback, useEffect, useRef, useState } from "react";
import { Image, Text, TextInput, TouchableOpacity, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { v1 as defaultApi } from "@/api/v1";
import { createSubmissionKeys, isDsdJobId } from "@/api/dsd";
import { useIsOffline } from "@/hooks/useNetworkState";
import { queryClient } from "@/utils/queryClient";
import { notifyServerRefresh } from "@/utils/syncRefresh";
import { convertToJpeg } from "@/utils/photoPrep";
import { showToast } from "@/utils/toast";
import { normalizeJobStatus } from "@/utils/jobStatusActions";
import {
  buildRemovalBody,
  describeRemovalFailure,
  extractItemId,
  normalizeRemovalResult,
  normalizeRemovalsList,
  parseRemovalQuantity,
  REMOVAL_MESSAGES,
  REMOVAL_REASONS,
  sanitizeRemovalNote,
  validateRemovalDraft,
} from "@/utils/removals";
import { Button, C, Card, Notice, Stepper } from "./ui";

function jobLabel(job) {
  return job?.title || job?.client_name || "Job";
}

function itemLabel(item) {
  return item?.name || item?.itemName || item?.barcode || "Item";
}

export default function DsdRemoveFlow({
  job,
  onChangeJob,
  api = defaultApi,
  imagePicker = ImagePicker,
  preparePhoto = convertToJpeg,
  fetchBlob = async (uri) => (await fetch(uri)).blob(),
}) {
  const offline = useIsOffline();
  const keys = useRef(createSubmissionKeys());
  const busy = useRef(false);
  const mounted = useRef(true);

  const [scan, setScan] = useState("");
  const [search, setSearch] = useState("");
  const [results, setResults] = useState([]);
  const [jobItems, setJobItems] = useState([]);
  const [selectedItem, setSelectedItem] = useState(null);
  const [quantity, setQuantity] = useState(1);
  const [qtyText, setQtyText] = useState("1");
  const [reason, setReason] = useState(null);
  const [note, setNote] = useState("");
  // photo: null | { uri, uploaded?: { attachmentId } }  (attachmentId = id of the purpose "removal" attachment)
  const [photo, setPhoto] = useState(null);
  const [capturingPhoto, setCapturingPhoto] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState(null);
  const [removals, setRemovals] = useState([]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refreshRemovals = useCallback(async () => {
    if (!job?.id || typeof api.listJobRemovals !== "function") {
      if (mounted.current) setRemovals([]);
      return;
    }
    try {
      const r = await api.listJobRemovals(job.id);
      if (!mounted.current) return;
      if (r && r.ok) {
        setRemovals(normalizeRemovalsList(r.data));
      } else if (r && (r.status === 404 || r.status === 501)) {
        setRemovals([]);
      }
    } catch {
      // Graceful fallback when endpoint is not yet live or temporarily unreachable.
    }
  }, [api, job?.id]);

  // Load quick-pick job/planogram items and recorded removals for this job.
  useEffect(() => {
    if (!job?.id) return undefined;
    let live = true;
    setJobItems([]);
    refreshRemovals();
    (async () => {
      const seen = new Set();
      const collected = [];
      const push = (it) => {
        const id = extractItemId(it);
        if (!id || seen.has(id)) return;
        seen.add(id);
        collected.push({
          id,
          lineItemId: it.lineItemId || null,
          name: it.name || it.itemName || it.description || it.sku || "Item",
          sku: it.sku || it.itemSku || null,
          barcode: it.barcode || null,
        });
      };
      try {
        if (typeof api.listLineItems === "function") {
          const li = await api.listLineItems(job.id);
          if (live && li && li.ok && li.data) {
            const arr = li.data.line_items || li.data.lineItems || [];
            for (const row of arr) {
              // row.id is the job line item id (1.2.13 lineItemId); the inventory item id is inventoryItemId.
              const id = row.inventoryItemId || row.itemId || row.item_id;
              if (id) push({ id, lineItemId: row.inventoryItemId ? row.id : null, name: row.name || row.description, sku: row.sku, barcode: row.barcode });
            }
          }
        }
      } catch {}
      const planogramItems = Array.isArray(job?.planogram?.items) ? job.planogram.items : [];
      for (const p of planogramItems) {
        const id = p.inventoryItemId || p.itemId || p.item_id || p.id;
        if (id) push({ id, name: p.name || p.itemName, sku: p.sku, barcode: p.barcode });
      }
      if (live && mounted.current) setJobItems(collected);
    })();
    return () => {
      live = false;
    };
  }, [api, job, refreshRemovals]);

  const pickItem = useCallback((item) => {
    const id = extractItemId(item);
    if (!id) return;
    setSelectedItem({
      id,
      lineItemId: item.lineItemId || null,
      name: itemLabel(item),
      sku: item.sku || item.itemSku || null,
      barcode: item.barcode || null,
    });
    setQuantity(1);
    setQtyText("1");
    setNotice(null);
  }, []);

  const handleScan = async (raw) => {
    const code = String(raw || "").trim();
    setScan("");
    if (!code) return;
    try {
      const r = await api.lookupBarcode(code);
      if (!mounted.current) return;
      if (r && r.ok && r.data && r.data.item) {
        pickItem(r.data.item);
        return;
      }
      if (r && r.status === 404) {
        setNotice(REMOVAL_MESSAGES.BARCODE_NOT_FOUND);
        return;
      }
      setNotice(REMOVAL_MESSAGES.LOOKUP_FAILED);
    } catch {
      if (mounted.current) setNotice(offline ? REMOVAL_MESSAGES.OFFLINE : REMOVAL_MESSAGES.NETWORK);
    }
  };

  const runSearch = async () => {
    const term = search.trim();
    if (!term) return;
    try {
      const r = await api.searchInventory(term, 20);
      if (!mounted.current) return;
      if (!r || !r.ok) {
        setResults([]);
        setNotice(REMOVAL_MESSAGES.SEARCH_FAILED);
        return;
      }
      setResults(Array.isArray(r.data?.items) ? r.data.items : []);
      setNotice(null);
    } catch {
      if (mounted.current) {
        setResults([]);
        setNotice(offline ? REMOVAL_MESSAGES.OFFLINE : REMOVAL_MESSAGES.NETWORK);
      }
    }
  };

  const onQtyChange = (val) => {
    const parsed = parseRemovalQuantity(val);
    if (parsed === null) {
      setNotice(REMOVAL_MESSAGES.BAD_QUANTITY);
      setQtyText(String(quantity));
      return;
    }
    setQuantity(parsed);
    setQtyText(String(parsed));
    setNotice(null);
  };

  // Live camera only (MQA-25: no photo-library chooser; MQA-13: allowsEditing: false).
  const captureDisputePhoto = async () => {
    if (capturingPhoto || submitting) return;
    setCapturingPhoto(true);
    setNotice(null);
    try {
      const perm = await imagePicker.requestCameraPermissionsAsync();
      if (!mounted.current) return;
      if (!perm || !perm.granted) {
        setNotice(REMOVAL_MESSAGES.CAMERA_PERMISSION);
        return;
      }
      const mediaTypes = imagePicker.MediaTypeOptions?.Images ?? ["images"];
      const res = await imagePicker.launchCameraAsync({
        mediaTypes,
        allowsEditing: false,
        quality: 0.8,
      });
      if (!mounted.current) return;
      if (!res || res.canceled || !Array.isArray(res.assets) || !res.assets[0]?.uri) return;
      setPhoto({ uri: res.assets[0].uri, uploaded: null });
    } catch {
      if (mounted.current) setNotice(REMOVAL_MESSAGES.CAMERA_FAILED);
    } finally {
      if (mounted.current) setCapturingPhoto(false);
    }
  };

  const uploadDisputePhotoIfNeeded = async () => {
    if (!photo) return null;
    if (photo.uploaded) return photo.uploaded;
    const prepped = await preparePhoto(photo.uri);
    const blob = await fetchBlob(prepped.uri);
    const up = await api.uploadJobFile(job.id, {
      blob,
      contentType: prepped.contentType || "image/jpeg",
      purpose: "removal",
    });
    if (!up || !up.ok) {
      return { error: true };
    }
    const att = await api.createAttachment(job.id, {
      storage_key: up.storageKey,
      file_url: up.url,
      purpose: "removal",
    });
    if (!att || !att.ok) {
      return { error: true };
    }
    const attData = att.data?.attachment || att.data || {};
    const attachmentId = attData.id ?? attData._id ?? null;
    // 1.2.13: photoAttachmentId must name a purpose "removal" photo on this job; without an id the photo is lost.
    if (!attachmentId) return { error: true };
    const uploaded = { attachmentId: String(attachmentId) };
    if (mounted.current) {
      setPhoto((prev) => (prev && prev.uri === photo.uri ? { ...prev, uploaded } : prev));
    }
    return uploaded;
  };

  const submit = async () => {
    if (busy.current) return;
    if (offline) return setNotice(REMOVAL_MESSAGES.OFFLINE);
    if (!job) return setNotice(REMOVAL_MESSAGES.NO_JOB);
    if (!isDsdJobId(job.id)) return setNotice(REMOVAL_MESSAGES.INVALID_JOB_ID);

    // A typed quantity that is not a whole number >= 1 is rejected, never silently replaced by the last good value.
    const parsedQty = parseRemovalQuantity(qtyText);
    if (parsedQty === null) return setNotice(REMOVAL_MESSAGES.BAD_QUANTITY);
    const effectiveQty = parsedQty;
    const validationErr = validateRemovalDraft({
      item: selectedItem,
      quantity: effectiveQty,
      reason,
      note,
    });
    if (validationErr) return setNotice(REMOVAL_MESSAGES[validationErr]);

    // Stable Idempotency-Key per removal attempt; changes if item/qty/reason/note/photo changes.
    const attemptFingerprint = {
      jobId: String(job.id),
      itemId: extractItemId(selectedItem),
      quantity: effectiveQty,
      reason: String(reason).trim().toLowerCase(),
      note: sanitizeRemovalNote(note),
      photoUri: photo ? photo.uri : null,
    };
    const idempotencyKey = keys.current.keyFor(attemptFingerprint);

    busy.current = true;
    setSubmitting(true);
    setNotice(null);
    try {
      let uploadedPhoto = null;
      if (photo) {
        uploadedPhoto = await uploadDisputePhotoIfNeeded();
        if (!mounted.current) return;
        if (!uploadedPhoto || uploadedPhoto.error) {
          setNotice(REMOVAL_MESSAGES.PHOTO_UPLOAD_FAILED);
          return;
        }
      }

      const body = buildRemovalBody({
        item: selectedItem,
        quantity: effectiveQty,
        reason,
        note,
        photoAttachmentId: uploadedPhoto ? uploadedPhoto.attachmentId : undefined,
      });

      const r = await api.createJobRemoval(job.id, body, { idempotencyKey });
      if (!mounted.current) return;
      if (r && r.ok) {
        keys.current.succeeded();
        showToast({ message: REMOVAL_MESSAGES.SUBMIT_SUCCESS, tone: "success" });
        // Clear item/reason/note/photo form for the next removal.
        setSelectedItem(null);
        setQuantity(1);
        setQtyText("1");
        setReason(null);
        setNote("");
        setPhoto(null);
        setNotice(null);
        // 1.2.13 201 { success, removal, removals, planogramCompliance, line_items }: show the returned
        // removals list right away, then refresh the job detail (line items, timeline) and the planogram.
        const result = normalizeRemovalResult(r.data);
        if (Array.isArray(r.data?.removals)) setRemovals(result.removals);
        else await refreshRemovals();
        try {
          queryClient.invalidateQueries({ queryKey: ["job-planogram", job.id] });
        } catch {
          // cache invalidation must never break the recorded removal
        }
        notifyServerRefresh({ source: "item-removal", jobId: String(job.id) });
        return;
      }
      const f = describeRemovalFailure(r);
      if (f.newKey) keys.current.conflict();
      setNotice(f.message);
    } catch {
      if (mounted.current) {
        setNotice(offline ? REMOVAL_MESSAGES.OFFLINE : REMOVAL_MESSAGES.NETWORK);
      }
    } finally {
      busy.current = false;
      if (mounted.current) setSubmitting(false);
    }
  };

  const isActiveStarted = normalizeJobStatus(job?.status) === "in_progress";
  const noteRequired = reason === "other";

  return (
    <View testID="dsd-flow-remove">
      {offline ? <Notice testID="dsd-offline" message={REMOVAL_MESSAGES.OFFLINE} /> : null}
      <Notice testID="dsd-notice" message={notice} />

      <Card testID="dsd-remove-job-card">
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ fontSize: 12, color: C.muted }}>Removing from</Text>
          {isActiveStarted ? (
            <View
              testID="dsd-active-job-badge"
              style={{
                backgroundColor: "#DCFCE7",
                paddingHorizontal: 8,
                paddingVertical: 2,
                borderRadius: 999,
              }}
            >
              <Text style={{ fontSize: 11, fontWeight: "700", color: "#15803D" }}>Active job</Text>
            </View>
          ) : null}
        </View>
        <Text testID="dsd-job-title" style={{ fontSize: 16, fontWeight: "600", color: C.text, marginTop: 2 }}>
          {jobLabel(job)}
        </Text>
        <TouchableOpacity testID="dsd-change-job" onPress={onChangeJob}>
          <Text style={{ color: C.blue, marginTop: 6 }}>Change job</Text>
        </TouchableOpacity>
      </Card>

      {!selectedItem ? (
        <>
          <Card>
            <Text style={{ fontSize: 14, color: C.muted, marginBottom: 8 }}>
              Scan or pick any item from the store shelf or this delivery to record a removal.
            </Text>
            <TextInput
              testID="dsd-remove-scan-input"
              value={scan}
              onChangeText={setScan}
              onSubmitEditing={() => handleScan(scan)}
              placeholder="Scan barcode or type it..."
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="done"
              blurOnSubmit={false}
              style={{
                borderWidth: 1,
                borderColor: C.disabled,
                borderRadius: 8,
                paddingHorizontal: 12,
                paddingVertical: 10,
                fontSize: 16,
                marginBottom: 8,
              }}
            />
            <Button
              testID="dsd-remove-scan-add"
              label="Select Item"
              disabled={!scan.trim()}
              onPress={() => handleScan(scan)}
            />
          </Card>

          <Card testID="dsd-remove-search">
            <Text style={{ fontSize: 16, fontWeight: "600", color: C.text, marginBottom: 8 }}>
              Search any item by name or SKU
            </Text>
            <TextInput
              testID="dsd-remove-search-input"
              value={search}
              onChangeText={setSearch}
              onSubmitEditing={runSearch}
              placeholder="Item name or SKU"
              returnKeyType="search"
              style={{
                borderWidth: 1,
                borderColor: C.disabled,
                borderRadius: 8,
                paddingHorizontal: 12,
                paddingVertical: 10,
                fontSize: 16,
                marginBottom: 8,
              }}
            />
            <Button
              testID="dsd-remove-search-go"
              kind="secondary"
              label="Search"
              disabled={!search.trim()}
              onPress={runSearch}
            />
            {results.map((it) => (
              <TouchableOpacity
                key={String(it.id)}
                testID={"dsd-remove-result-" + it.id}
                onPress={() => pickItem(it)}
                style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.border }}
              >
                <Text style={{ color: C.text, fontWeight: "600" }}>{itemLabel(it)}</Text>
                {it.sku ? <Text style={{ color: C.muted, fontSize: 12 }}>SKU {it.sku}</Text> : null}
              </TouchableOpacity>
            ))}
          </Card>

          {jobItems.length > 0 ? (
            <Card testID="dsd-remove-job-items">
              <Text style={{ fontSize: 15, fontWeight: "600", color: C.text, marginBottom: 6 }}>
                Items on this job
              </Text>
              {jobItems.map((it) => (
                <TouchableOpacity
                  key={it.id}
                  testID={"dsd-remove-job-item-" + it.id}
                  onPress={() => pickItem(it)}
                  style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.border }}
                >
                  <Text style={{ color: C.text, fontWeight: "600" }}>{it.name}</Text>
                  {it.sku ? <Text style={{ color: C.muted, fontSize: 12 }}>SKU {it.sku}</Text> : null}
                </TouchableOpacity>
              ))}
            </Card>
          ) : null}
        </>
      ) : (
        <Card testID="dsd-remove-form">
          <View
            testID="dsd-remove-selected-item"
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              paddingBottom: 10,
              marginBottom: 12,
              borderBottomWidth: 1,
              borderBottomColor: C.border,
            }}
          >
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 16, fontWeight: "700", color: C.text }}>
                {selectedItem.name}
              </Text>
              {selectedItem.sku ? (
                <Text style={{ fontSize: 12, color: C.muted }}>SKU {selectedItem.sku}</Text>
              ) : null}
            </View>
            <TouchableOpacity
              testID="dsd-remove-change-item"
              onPress={() => {
                setSelectedItem(null);
                setNotice(null);
              }}
            >
              <Text style={{ color: C.blue, fontWeight: "600" }}>Change</Text>
            </TouchableOpacity>
          </View>

          <Text style={{ fontSize: 14, fontWeight: "600", color: C.text, marginBottom: 6 }}>
            Quantity removed
          </Text>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 14,
            }}
          >
            <Stepper
              testID="dsd-remove-qty-step"
              value={quantity}
              onChange={(q) => onQtyChange(q)}
            />
            <TextInput
              testID="dsd-remove-qty-input"
              value={qtyText}
              onChangeText={(t) => {
                setQtyText(t);
                const parsed = parseRemovalQuantity(t);
                if (parsed !== null) setQuantity(parsed);
              }}
              onEndEditing={() => onQtyChange(qtyText)}
              onSubmitEditing={() => onQtyChange(qtyText)}
              keyboardType="number-pad"
              accessibilityLabel="Quantity removed"
              style={{
                borderWidth: 1,
                borderColor: C.disabled,
                borderRadius: 8,
                width: 80,
                paddingHorizontal: 8,
                paddingVertical: 6,
                textAlign: "center",
                fontSize: 16,
              }}
            />
          </View>

          <Text style={{ fontSize: 14, fontWeight: "600", color: C.text, marginBottom: 8 }}>
            Reason
          </Text>
          <View
            testID="dsd-remove-reasons"
            style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 14 }}
          >
            {REMOVAL_REASONS.map((r) => {
              const active = reason === r.code;
              return (
                <TouchableOpacity
                  key={r.code}
                  testID={"dsd-remove-reason-" + r.code}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    setReason(r.code);
                    setNotice(null);
                  }}
                  style={{
                    paddingVertical: 8,
                    paddingHorizontal: 12,
                    borderRadius: 18,
                    backgroundColor: active ? C.blue : "#F3F4F6",
                    borderWidth: 1,
                    borderColor: active ? C.blue : C.border,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: "600",
                      color: active ? "#FFFFFF" : C.text,
                    }}
                  >
                    {r.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={{ fontSize: 14, fontWeight: "600", color: C.text, marginBottom: 6 }}>
            {noteRequired ? "Note (required for Other)" : "Note (optional)"}
          </Text>
          <TextInput
            testID="dsd-remove-note-input"
            value={note}
            onChangeText={(t) => {
              setNote(t);
              if (notice === REMOVAL_MESSAGES.NOTE_REQUIRED) setNotice(null);
            }}
            placeholder={noteRequired ? "Describe the reason (required)" : "Add a note (optional)"}
            multiline
            style={{
              borderWidth: 1,
              borderColor: noteRequired && !sanitizeRemovalNote(note) ? "#F59E0B" : C.disabled,
              borderRadius: 8,
              paddingHorizontal: 12,
              paddingVertical: 10,
              fontSize: 14,
              minHeight: 56,
              marginBottom: 14,
            }}
          />

          <View style={{ marginBottom: 14 }}>
            {!photo ? (
              <Button
                testID="dsd-remove-photo-btn"
                kind="secondary"
                label={capturingPhoto ? "Opening camera..." : "Add Photo (Recommended for disputes)"}
                disabled={capturingPhoto || submitting}
                onPress={captureDisputePhoto}
              />
            ) : (
              <View testID="dsd-remove-photo-preview">
                <Image
                  source={{ uri: photo.uri }}
                  style={{ width: "100%", height: 140, borderRadius: 8, marginBottom: 8 }}
                  resizeMode="cover"
                />
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Button
                      testID="dsd-remove-photo-retake"
                      kind="secondary"
                      label="Retake"
                      disabled={capturingPhoto || submitting}
                      onPress={captureDisputePhoto}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Button
                      testID="dsd-remove-photo-clear"
                      kind="secondary"
                      label="Remove Photo"
                      disabled={submitting}
                      onPress={() => setPhoto(null)}
                    />
                  </View>
                </View>
              </View>
            )}
          </View>

          <Button
            testID="dsd-remove-submit"
            label={submitting ? "Recording..." : "Record Removal"}
            disabled={submitting || offline}
            onPress={submit}
          />
        </Card>
      )}

      {removals.length > 0 ? (
        <Card testID="dsd-remove-summary">
          <Text style={{ fontSize: 15, fontWeight: "700", color: C.text, marginBottom: 6 }}>
            {"Recorded Removals (" + removals.length + ")"}
          </Text>
          {removals.map((r, idx) => (
            <View
              key={String(r.id || idx)}
              testID={"dsd-remove-summary-item-" + (r.id || idx)}
              style={{
                paddingVertical: 8,
                borderTopWidth: idx === 0 ? 0 : 1,
                borderTopColor: C.border,
              }}
            >
              <Text style={{ fontSize: 14, fontWeight: "600", color: C.text }}>
                {r.itemName + " · Removed " + r.quantity}
              </Text>
              <Text style={{ fontSize: 12, color: C.muted }}>
                {r.reasonLabel}
                {r.offloadStatus === "pending_offload" ? " · Pending offload" : ""}
                {r.hasPhoto ? " · Photo attached" : ""}
              </Text>
            </View>
          ))}
        </Card>
      ) : null}
    </View>
  );
}
