// vc14 item 3: Photos tab gallery, matching the Web Admin Photos page (PhotosGallery.tsx, GRO-50):
// search, From / To dates, Customer, Location, Job ID, Driver / Technician (Admin only), Purpose and
// Source filters; "Showing X of Y photos"; date groups; photo cards with place, time, driver, job and
// purpose badges; Load More (cursor pagination); pull-to-refresh; tap a photo to open the lightbox.
//
// Read-only (MQA-25): there is no picker, camera or control that adds photos here.
// Technician scoping: Technician / DSD Driver never see the Driver / Technician filter and never send
// driverId; the API scopes their results to jobs assigned to them.
// Errors use fixed copy chosen by HTTP status; server messages are never shown.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View, Text, TextInput, Pressable, ScrollView, RefreshControl, ActivityIndicator, Modal, StyleSheet,
} from "react-native";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Camera, ChevronDown, ImageOff, Search, SlidersHorizontal, X } from "lucide-react-native";
import { v1 } from "@/api/v1";
import { useAuthStore } from "@/utils/auth/store";
import { BLEND, FONT_FAMILY, RADIUS } from "@/constants/brand";
import { useBrandFont } from "@/theme/fonts";
import { PhotoLightbox } from "./PhotoLightbox";
import { photoImageCacheKey } from "@/utils/photoImageCache";
import {
  EMPTY_FILTER_OPTIONS,
  EMPTY_PHOTO_FILTERS,
  PHOTOS_EMPTY_COPY,
  PHOTOS_EMPTY_FILTERED_COPY,
  PHOTOS_LOAD_FAILED_COPY,
  PHOTOS_MORE_FAILED_COPY,
  appendPhotos,
  buildPhotosQuery,
  canUseDriverPhotoFilter,
  deviceTimeZone,
  driverInitials,
  formatPhotoTime,
  groupPhotosByDate,
  hasActivePhotoFilters,
  locationsForCustomer,
  parsePhotoFiltersEnvelope,
  parsePhotosEnvelope,
  photoJobLabel,
  photoPlaceName,
  photoThumbSrc,
  photosErrorCopy,
  purposeLabel,
  reconcileLocationForCustomer,
  resetPhotoFilters,
  showingCountCopy,
  sourceLabel,
} from "@/utils/photosGallery";

const TEXT_DEBOUNCE_MS = 350;

function Thumb({ photo, alt, userId }) {
  const src = photoThumbSrc(photo);
  // vc27: presigned URLs change per request, so cache by user + photo id + variant.
  const cacheKey = photoImageCacheKey(userId, photo && photo.id, "thumb");
  const [failedSrc, setFailedSrc] = useState(null);
  if (!src || failedSrc === src) {
    return (
      <View testID="photo-thumb-unavailable" accessibilityRole="image" accessibilityLabel={alt + " (photo unavailable)"} style={styles.thumbUnavailable}>
        <ImageOff size={26} color="#90A4AE" />
      </View>
    );
  }
  return (
    <Image
      testID="photo-thumb-img"
      source={cacheKey ? { uri: src, cacheKey } : { uri: src }}
      cachePolicy="memory-disk"
      recyclingKey={cacheKey}
      accessibilityLabel={alt}
      contentFit="cover"
      style={styles.thumb}
      onError={() => setFailedSrc(src)}
    />
  );
}

function OptionPicker({ label, value, options, onChange, testID, allLabel }) {
  const [open, setOpen] = useState(false);
  const insets = useSafeAreaInsets();
  const selected = options.find((o) => o.value === value);
  const choose = (v) => {
    onChange(v);
    setOpen(false);
  };
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label + ": " + (selected ? selected.label : allLabel)}
        onPress={() => setOpen(true)}
        style={styles.select}
      >
        <Text numberOfLines={1} style={{ flex: 1, color: selected ? BLEND.text : BLEND.textMuted, fontSize: 14 }}>
          {selected ? selected.label : allLabel}
        </Text>
        <ChevronDown size={16} color={BLEND.textMuted} />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => setOpen(false)} accessibilityLabel={"Close " + label} testID={testID + "-backdrop"}>
          <View style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]}>
            <Text style={[styles.label, { fontSize: 13, marginBottom: 6 }]}>{label}</Text>
            <ScrollView style={{ maxHeight: 360 }}>
              {[{ value: "", label: allLabel }, ...options].map((o) => {
                const active = o.value === value;
                return (
                  <Pressable
                    key={o.value || "__all"}
                    testID={testID + "-option-" + (o.value || "all")}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => choose(o.value)}
                    style={[styles.option, active && { backgroundColor: BLEND.primaryTint }]}
                  >
                    <Text style={{ color: active ? BLEND.primary : BLEND.text, fontSize: 15, fontWeight: active ? "600" : "400" }}>{o.label}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

export function PhotosGallery() {
  const role = useAuthStore((s) => s.user && s.user.role);
  const userId = useAuthStore((s) => s.user && s.user.id);
  const showDriverFilter = canUseDriverPhotoFilter(role);
  const tz = useMemo(() => deviceTimeZone(), []);
  const heading = useBrandFont(FONT_FAMILY.headingBold);

  const [draft, setDraft] = useState({ ...EMPTY_PHOTO_FILTERS });
  const [applied, setApplied] = useState({ ...EMPTY_PHOTO_FILTERS });
  const [options, setOptions] = useState(EMPTY_FILTER_OPTIONS);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [photos, setPhotos] = useState([]);
  const [total, setTotal] = useState(null);
  const [nextCursor, setNextCursor] = useState(null);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [error, setError] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [openIndex, setOpenIndex] = useState(null);

  const requestKey = JSON.stringify(applied) + "#" + reloadKey;
  const [doneKey, setDoneKey] = useState(null);
  const loading = doneKey !== requestKey;

  const seq = useRef(0);
  const moreBusy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Debounce text inputs (search, job id) into the applied filters.
  useEffect(() => {
    if (draft.q === applied.q && draft.jobId === applied.jobId) return undefined;
    const t = setTimeout(() => setApplied((a) => ({ ...a, q: draft.q, jobId: draft.jobId })), TEXT_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [draft.q, draft.jobId, applied.q, applied.jobId]);

  // Filter choices (GET /v1/photos/filters). A failure leaves the lists empty; the feed still works.
  useEffect(() => {
    let alive = true;
    Promise.resolve()
      .then(() => v1.getPhotoFilters())
      .then((res) => {
        if (alive && res && res.ok) setOptions(parsePhotoFiltersEnvelope(res.data));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [reloadKey]);

  // First page for the applied filters. A sequence number drops stale responses.
  useEffect(() => {
    const my = ++seq.current;
    moreBusy.current = false;
    const params = buildPhotosQuery(applied, { allowDriverFilter: showDriverFilter });
    Promise.resolve()
      .then(() => v1.listPhotos(params))
      .then((res) => {
        if (my !== seq.current || !mounted.current) return;
        if (!res || !res.ok) {
          setPhotos([]);
          setTotal(null);
          setNextCursor(null);
          setError(photosErrorCopy(res ? res.status : 0));
        } else {
          const page = parsePhotosEnvelope(res.data);
          setPhotos(appendPhotos([], page.photos));
          setTotal(page.pagination.total);
          setNextCursor(page.pagination.has_more ? page.pagination.next_cursor : null);
          setError(null);
        }
        setLoadedOnce(true);
        setOpenIndex(null);
      })
      .catch(() => {
        if (my !== seq.current || !mounted.current) return;
        setPhotos([]);
        setTotal(null);
        setNextCursor(null);
        setError(PHOTOS_LOAD_FAILED_COPY);
        setLoadedOnce(true);
        setOpenIndex(null);
      })
      .finally(() => {
        if (my !== seq.current || !mounted.current) return;
        setLoadingMore(false);
        setMoreError(null);
        setRefreshing(false);
        setDoneKey(requestKey);
      });
  }, [applied, reloadKey, requestKey, showDriverFilter]);

  const loadMore = useCallback(async () => {
    if (moreBusy.current || !nextCursor) return;
    moreBusy.current = true;
    const my = seq.current;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const params = buildPhotosQuery(applied, { cursor: nextCursor, allowDriverFilter: showDriverFilter });
      const res = await v1.listPhotos(params);
      if (my !== seq.current || !mounted.current) return;
      if (!res || !res.ok) {
        setMoreError(photosErrorCopy(res ? res.status : 0, PHOTOS_MORE_FAILED_COPY));
        return;
      }
      const page = parsePhotosEnvelope(res.data);
      setPhotos((prev) => appendPhotos(prev, page.photos));
      if (page.pagination.total !== null) setTotal(page.pagination.total);
      setNextCursor(page.pagination.has_more && page.pagination.next_cursor !== nextCursor ? page.pagination.next_cursor : null);
    } catch {
      if (my === seq.current && mounted.current) setMoreError(PHOTOS_MORE_FAILED_COPY);
    } finally {
      moreBusy.current = false;
      if (my === seq.current && mounted.current) setLoadingMore(false);
    }
  }, [nextCursor, applied, showDriverFilter]);

  const setField = (k, v) => {
    setDraft((d) => {
      const next = { ...d, [k]: v };
      if (k === "accountId") next.locationId = reconcileLocationForCustomer(d.locationId, v, options.locations);
      return next;
    });
    if (k === "q" || k === "jobId") return;
    setApplied((a) => {
      const next = { ...a, [k]: v };
      if (k === "accountId") next.locationId = reconcileLocationForCustomer(a.locationId, v, options.locations);
      return next;
    });
  };

  const active = hasActivePhotoFilters(draft) || hasActivePhotoFilters(applied);
  const clearFilters = () => {
    setDraft(resetPhotoFilters());
    setApplied(resetPhotoFilters());
  };
  const onRefresh = () => {
    setRefreshing(true);
    setReloadKey((k) => k + 1);
  };

  const locationOptions = useMemo(() => locationsForCustomer(options.locations, draft.accountId), [options.locations, draft.accountId]);
  const groups = useMemo(() => groupPhotosByDate(photos, tz), [photos, tz]);
  const indexOf = useMemo(() => new Map(photos.map((p, i) => [p.id, i])), [photos]);
  const filterCount = ["from", "to", "accountId", "locationId", "jobId", "driverId", "purpose", "source"].filter(
    (k) => (k !== "driverId" || showDriverFilter) && String(draft[k] || "").trim() !== "",
  ).length;

  return (
    <View style={{ flex: 1, backgroundColor: BLEND.screen }} testID="photos-gallery">
      <ScrollView
        testID="photos-scroll"
        contentContainerStyle={{ padding: 12, paddingBottom: 32 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={BLEND.primary} colors={[BLEND.primary]} />}
      >
        <View style={styles.card}>
          <Text style={[{ fontSize: 20, fontWeight: "700", color: BLEND.text, marginBottom: 10 }, heading]} accessibilityRole="header">
            Photos
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View style={styles.searchBox}>
              <Search size={16} color={BLEND.textMuted} />
              <TextInput
                testID="photos-search"
                accessibilityLabel="Search"
                placeholder="Search photos, jobs, locations"
                placeholderTextColor={BLEND.textMuted}
                value={draft.q}
                maxLength={200}
                onChangeText={(t) => setField("q", t)}
                returnKeyType="search"
                onSubmitEditing={() => setApplied((a) => ({ ...a, q: draft.q, jobId: draft.jobId }))}
                style={styles.searchInput}
              />
              {draft.q ? (
                <Pressable testID="photos-search-clear" accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => setField("q", "")} hitSlop={8}>
                  <X size={16} color={BLEND.textMuted} />
                </Pressable>
              ) : null}
            </View>
            <Pressable
              testID="photos-filters-toggle"
              accessibilityRole="button"
              accessibilityLabel="Filters"
              accessibilityState={{ expanded: filtersOpen }}
              onPress={() => setFiltersOpen((o) => !o)}
              style={[styles.filterBtn, (filtersOpen || filterCount > 0) && { backgroundColor: BLEND.primary, borderColor: BLEND.primary }]}
            >
              <SlidersHorizontal size={18} color={filtersOpen || filterCount > 0 ? "#FFFFFF" : BLEND.primary} />
              {filterCount > 0 ? <Text style={{ color: "#FFFFFF", fontWeight: "700", marginLeft: 4 }}>{filterCount}</Text> : null}
            </Pressable>
          </View>

          {filtersOpen ? (
            <View testID="photos-filters" style={{ marginTop: 12 }}>
              <View style={styles.row}>
                <View style={styles.field}>
                  <Text style={styles.label}>From</Text>
                  <TextInput
                    testID="photos-from"
                    accessibilityLabel="From"
                    placeholder="YYYY-MM-DD"
                    placeholderTextColor={BLEND.textMuted}
                    value={draft.from}
                    maxLength={10}
                    keyboardType="numbers-and-punctuation"
                    onChangeText={(t) => setField("from", t)}
                    style={styles.input}
                  />
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>To</Text>
                  <TextInput
                    testID="photos-to"
                    accessibilityLabel="To"
                    placeholder="YYYY-MM-DD"
                    placeholderTextColor={BLEND.textMuted}
                    value={draft.to}
                    maxLength={10}
                    keyboardType="numbers-and-punctuation"
                    onChangeText={(t) => setField("to", t)}
                    style={styles.input}
                  />
                </View>
              </View>
              <OptionPicker
                label="Customer"
                testID="photos-customer"
                allLabel="All customers"
                value={draft.accountId}
                options={options.customers.map((c) => ({ value: c.id, label: c.name }))}
                onChange={(v) => setField("accountId", v)}
              />
              <OptionPicker
                label="Location"
                testID="photos-location"
                allLabel="All locations"
                value={draft.locationId}
                options={locationOptions.map((l) => ({ value: l.id, label: l.name + (l.address ? " - " + l.address : "") }))}
                onChange={(v) => setField("locationId", v)}
              />
              <View style={styles.field}>
                <Text style={styles.label}>Job ID</Text>
                <TextInput
                  testID="photos-job"
                  accessibilityLabel="Job ID"
                  placeholder="Job ID or number"
                  placeholderTextColor={BLEND.textMuted}
                  value={draft.jobId}
                  maxLength={100}
                  onChangeText={(t) => setField("jobId", t)}
                  style={styles.input}
                />
              </View>
              {showDriverFilter ? (
                <OptionPicker
                  label="Driver / Technician"
                  testID="photos-driver"
                  allLabel="All drivers"
                  value={draft.driverId}
                  options={options.drivers.map((d) => ({ value: d.id, label: d.name }))}
                  onChange={(v) => setField("driverId", v)}
                />
              ) : null}
              <View style={styles.row}>
                <View style={{ flex: 1 }}>
                  <OptionPicker
                    label="Purpose"
                    testID="photos-purpose"
                    allLabel="All purposes"
                    value={draft.purpose}
                    options={options.purposes.map((p) => ({ value: p, label: purposeLabel(p) }))}
                    onChange={(v) => setField("purpose", v)}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <OptionPicker
                    label="Source"
                    testID="photos-source"
                    allLabel="All sources"
                    value={draft.source}
                    options={options.sources.map((s) => ({ value: s, label: sourceLabel(s) }))}
                    onChange={(v) => setField("source", v)}
                  />
                </View>
              </View>
              {active ? (
                <Pressable testID="photos-clear" accessibilityRole="button" onPress={clearFilters} style={styles.clearBtn}>
                  <Text style={{ color: BLEND.primary, fontWeight: "600" }}>Clear Filters</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {loadedOnce && !loading && !error ? (
            <Text testID="photos-count" style={{ marginTop: 10, color: BLEND.textMuted, fontSize: 13 }}>
              {showingCountCopy(photos.length, total)}
            </Text>
          ) : null}
        </View>

        {error && !loading ? (
          <View style={styles.errorBox} testID="photos-error" accessibilityRole="alert">
            <Text style={{ color: "#991B1B", flex: 1 }}>{error}</Text>
            <Pressable testID="photos-retry" accessibilityRole="button" onPress={() => setReloadKey((k) => k + 1)} style={styles.retryBtn}>
              <Text style={{ color: BLEND.text, fontWeight: "600" }}>Retry</Text>
            </Pressable>
          </View>
        ) : null}

        {loading && !error ? (
          <View testID="photos-loading" accessibilityLiveRegion="polite" style={{ paddingVertical: 24, alignItems: "center" }}>
            <ActivityIndicator color={BLEND.primary} />
            <Text style={{ color: BLEND.textMuted, marginTop: 8 }}>Loading photos…</Text>
          </View>
        ) : null}

        {!loading && !error && loadedOnce && photos.length === 0 ? (
          <View style={[styles.card, { alignItems: "center", paddingVertical: 40 }]} testID="photos-empty">
            <Camera size={32} color={BLEND.textMuted} />
            <Text style={{ marginTop: 10, color: BLEND.textMuted }}>
              {hasActivePhotoFilters(applied) ? PHOTOS_EMPTY_FILTERED_COPY : PHOTOS_EMPTY_COPY}
            </Text>
          </View>
        ) : null}

        {!loading && !error && photos.length > 0
          ? groups.map((g) => (
              <View key={g.key} testID="photos-date-group" style={{ marginBottom: 14 }}>
                <Text testID="photos-date-header" style={[{ fontWeight: "700", fontSize: 16, color: BLEND.text, marginVertical: 8 }, heading]}>
                  {g.label}
                </Text>
                <View style={styles.grid}>
                  {g.photos.map((p) => {
                    const place = photoPlaceName(p);
                    const jobLabel = photoJobLabel(p);
                    const idx = indexOf.get(p.id);
                    return (
                      <Pressable
                        key={p.id}
                        testID={"photo-card-" + p.id}
                        accessibilityRole="button"
                        accessibilityLabel={"Open photo: " + place}
                        onPress={() => setOpenIndex(idx)}
                        style={styles.photoCard}
                      >
                        <Thumb photo={p} alt={place} userId={userId} />
                        <View style={{ padding: 8 }}>
                          <Text numberOfLines={1} testID="photo-place" style={{ fontWeight: "600", color: BLEND.text, fontSize: 13 }}>{place}</Text>
                          {p.customer && p.customer.name && p.customer.name !== place ? (
                            <Text numberOfLines={1} testID="photo-customer" style={{ color: BLEND.textSecondary, fontSize: 12 }}>{p.customer.name}</Text>
                          ) : null}
                          <View style={{ flexDirection: "row", alignItems: "center", marginTop: 2 }}>
                            <Text testID="photo-time" style={{ color: BLEND.textMuted, fontSize: 12 }}>{formatPhotoTime(p, tz)}</Text>
                            {p.driver && p.driver.name ? (
                              <>
                                <Text style={{ color: BLEND.textMuted, fontSize: 12 }}> {"\u00b7"} </Text>
                                <View style={styles.initials}>
                                  <Text style={{ color: "#FFFFFF", fontSize: 9, fontWeight: "600" }}>{driverInitials(p.driver.name)}</Text>
                                </View>
                                <Text numberOfLines={1} testID="photo-driver" style={{ color: BLEND.textMuted, fontSize: 12, marginLeft: 4, flexShrink: 1 }}>
                                  {p.driver.name}
                                </Text>
                              </>
                            ) : null}
                          </View>
                          {p.caption ? (
                            <Text numberOfLines={2} testID="photo-caption" style={{ color: BLEND.textSecondary, fontSize: 12, marginTop: 2 }}>{p.caption}</Text>
                          ) : null}
                          {jobLabel || p.purpose ? (
                            <View style={{ marginTop: 4, flexDirection: "row", gap: 4, flexWrap: "wrap" }}>
                              {jobLabel ? (
                                <View style={[styles.badge, { backgroundColor: "#F3F4F6", borderColor: BLEND.border }]} testID="photo-job-badge">
                                  <Text style={{ color: BLEND.textSecondary, fontSize: 11, fontWeight: "600" }}>{jobLabel}</Text>
                                </View>
                              ) : null}
                              {p.purpose ? (
                                <View style={[styles.badge, { backgroundColor: BLEND.primaryTint, borderColor: BLEND.primaryTintBorder }]} testID="photo-purpose-badge">
                                  <Text style={{ color: BLEND.primary, fontSize: 11, fontWeight: "600" }}>{purposeLabel(p.purpose)}</Text>
                                </View>
                              ) : null}
                            </View>
                          ) : null}
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ))
          : null}

        {!loading && !error && nextCursor ? (
          <View style={{ alignItems: "center", marginVertical: 16 }}>
            {moreError ? (
              <Text accessibilityRole="alert" testID="photos-more-error" style={{ color: "#92400E", marginBottom: 8 }}>{moreError}</Text>
            ) : null}
            <Pressable testID="photos-load-more" accessibilityRole="button" onPress={loadMore} disabled={loadingMore} style={styles.loadMore}>
              <Text style={{ color: BLEND.text, fontWeight: "600" }}>{loadingMore ? "Loading…" : "Load More"}</Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>

      {openIndex !== null && photos[openIndex] ? (
        <PhotoLightbox photos={photos} index={openIndex} tz={tz} onIndex={setOpenIndex} onClose={() => setOpenIndex(null)} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: BLEND.card,
    borderRadius: RADIUS.card,
    borderWidth: 1,
    borderColor: BLEND.border,
    padding: 12,
    marginBottom: 12,
  },
  row: { flexDirection: "row", gap: 8 },
  field: { flex: 1, marginBottom: 10 },
  label: { fontSize: 11, color: BLEND.textSecondary, marginBottom: 2, fontWeight: "600" },
  input: {
    borderWidth: 1, borderColor: BLEND.border, borderRadius: RADIUS.control, paddingHorizontal: 10, paddingVertical: 8,
    color: BLEND.text, fontSize: 14, backgroundColor: BLEND.card,
  },
  searchBox: {
    flex: 1, flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderColor: BLEND.border,
    borderRadius: RADIUS.pill, paddingHorizontal: 12, backgroundColor: BLEND.card,
  },
  searchInput: { flex: 1, paddingVertical: 8, color: BLEND.text, fontSize: 14 },
  filterBtn: {
    minWidth: 44, height: 40, paddingHorizontal: 10, borderRadius: RADIUS.pill, borderWidth: 1, borderColor: BLEND.border,
    flexDirection: "row", alignItems: "center", justifyContent: "center", backgroundColor: BLEND.card,
  },
  select: {
    flexDirection: "row", alignItems: "center", borderWidth: 1, borderColor: BLEND.border, borderRadius: RADIUS.control,
    paddingHorizontal: 10, paddingVertical: 10, backgroundColor: BLEND.card,
  },
  sheetBackdrop: { flex: 1, backgroundColor: "rgba(17,24,39,0.45)", justifyContent: "flex-end" },
  sheet: { backgroundColor: BLEND.card, borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 16 },
  option: { paddingVertical: 12, paddingHorizontal: 10, borderRadius: RADIUS.control },
  clearBtn: { alignSelf: "flex-start", paddingVertical: 6 },
  errorBox: {
    flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#FEF2F2", borderWidth: 1, borderColor: "#FECACA",
    borderRadius: RADIUS.card, padding: 12, marginBottom: 12,
  },
  retryBtn: { borderWidth: 1, borderColor: BLEND.border, borderRadius: RADIUS.pill, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: BLEND.card },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  photoCard: {
    width: "48%", flexGrow: 1, backgroundColor: BLEND.card, borderRadius: RADIUS.card, borderWidth: 1, borderColor: BLEND.border, overflow: "hidden",
  },
  thumb: { width: "100%", aspectRatio: 4 / 3, backgroundColor: "#ECEFF1" },
  thumbUnavailable: { width: "100%", aspectRatio: 4 / 3, backgroundColor: "#ECEFF1", alignItems: "center", justifyContent: "center" },
  badge: { borderRadius: RADIUS.pill, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 2 },
  initials: { width: 16, height: 16, borderRadius: 8, backgroundColor: BLEND.primary, alignItems: "center", justifyContent: "center" },
  loadMore: {
    borderWidth: 1, borderColor: BLEND.border, borderRadius: RADIUS.pill, paddingHorizontal: 20, paddingVertical: 10, backgroundColor: BLEND.card,
  },
});

export default PhotosGallery;
