import { useState } from "react";
import {
  ScrollView,
  View,
  Text,
  TouchableOpacity,
  RefreshControl,
} from "react-native";
import { router } from "expo-router";
import {
  Briefcase,
  User,
  Calendar,
  MapPin,
  ChevronRight,
} from "lucide-react-native";
import { BLEND } from "@/constants/brand";
import {
  getStatusColor,
  getStatusLabel,
  getPriorityColor,
} from "@/utils/jobHelpers";
import { activeQueueJobs, isClosedJobStatus } from "@/utils/todaysQueue";
import { pinNearestOpenJob, nearestBadgeLabel, isNearestJob } from "@/utils/nearestJob";

// A badge only for a non-empty string that is not "normal" (case-insensitive). Missing / null / non-string -> none.
export function hasPriorityBadge(priority) {
  return (
    typeof priority === "string" &&
    priority.trim() !== "" &&
    priority.trim().toLowerCase() !== "normal"
  );
}


// vc20 (Bryan): every role gets an Open / Completed segmented toggle on the Jobs tab, default Open.
// Open = jobs still to do (not completed, not canceled). Completed = closed jobs (completed, and
// canceled / cancelled, which carry their own "Cancelled" badge so they are never mistaken for done
// work). Office roles (Dispatch Manager, Admin, ...) still see completed / canceled jobs, now under
// the Completed segment instead of mixed into one list.
export const JOBS_SEGMENTS = Object.freeze({ OPEN: "open", COMPLETED: "completed" });

export function closedJobs(jobs) {
  if (!Array.isArray(jobs)) return [];
  return jobs.filter((j) => j && isClosedJobStatus(j.status));
}

export function JobsSegmentToggle({ segment, onChange, openCount, completedCount }) {
  const items = [
    { key: JOBS_SEGMENTS.OPEN, label: `Open (${openCount})` },
    { key: JOBS_SEGMENTS.COMPLETED, label: `Completed (${completedCount})` },
  ];
  return (
    <View
      testID="jobs-segment-toggle"
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        backgroundColor: BLEND.primaryTint,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: BLEND.primaryTintBorder,
        padding: 4,
        marginBottom: 12,
      }}
    >
      {items.map((item) => {
        const selected = segment === item.key;
        return (
          <TouchableOpacity
            key={item.key}
            testID={`jobs-segment-${item.key}`}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={item.label}
            onPress={() => onChange(item.key)}
            style={{
              flex: 1,
              alignItems: "center",
              paddingVertical: 9,
              borderRadius: 9,
              backgroundColor: selected ? BLEND.primary : "transparent",
            }}
          >
            <Text style={{ fontSize: 14, fontWeight: "700", color: selected ? BLEND.onPrimary : BLEND.primary }}>
              {item.label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

export function JobsList({
  jobs,
  refreshing,
  onRefresh,
  insets,
  accent = BLEND.primary,
  hasMore = false,
  onLoadMore,
  loadingMore,
  // vc21: driver's current position ({ latitude, longitude }) or null. Null -> normal order, no badge.
  driverLocation = null,
}) {
  // MQA-17: for field roles (Technician, DSD Driver) completed and canceled jobs drop out of
  // Today's Jobs (the active queue). QA #74 M-2: office roles (Dispatch Manager, Admin, ...) keep
  // seeing every job, including completed and canceled ones, in their company / office view.
  // vc20: defaults to Open every time the Jobs tab mounts.
  const [segment, setSegment] = useState(JOBS_SEGMENTS.OPEN);
  const showCompleted = segment === JOBS_SEGMENTS.COMPLETED;
  const openJobs = activeQueueJobs(jobs);
  const finishedJobs = closedJobs(jobs);
  // vc21 (Bryan): on the Open view only, pin the nearest open job to the top and mark it "Nearest".
  // Completed keeps its normal order and never shows the badge. No position / no coordinates -> unchanged.
  const pinned = showCompleted
    ? { jobs: openJobs, nearestJobId: null, nearestDistanceMiles: null }
    : pinNearestOpenJob(openJobs, driverLocation);
  const queueJobs = showCompleted ? finishedJobs : pinned.jobs;
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{
        padding: 16,
        paddingBottom: insets.bottom + 24,
      }}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
      }
    >
      <Text
        style={{
          fontSize: 16,
          fontWeight: "700",
          color: "#111827",
          marginBottom: 8,
        }}
      >
        Today's Jobs
      </Text>
      {(
        <JobsSegmentToggle
          segment={segment}
          onChange={setSegment}
          openCount={openJobs.length}
          completedCount={finishedJobs.length}
        />
      )}
      {queueJobs.length === 0 ? (
        <View
          style={{
            backgroundColor: "#fff",
            borderRadius: 12,
            padding: 40,
            alignItems: "center",
            marginTop: 8,
          }}
        >
          <Briefcase size={48} color="#9CA3AF" />
          <Text
            style={{
              fontSize: 16,
              color: "#6B7280",
              marginTop: 16,
              textAlign: "center",
              fontWeight: "500",
            }}
          >
            {showCompleted ? "No completed jobs yet" : "No jobs assigned yet"}
          </Text>
          <Text
            style={{
              fontSize: 14,
              color: "#9CA3AF",
              marginTop: 8,
              textAlign: "center",
            }}
          >
            {showCompleted ? "Jobs you complete will show up here" : "Check back later for new assignments"}
          </Text>
        </View>
      ) : (
        queueJobs.map((job) => {
          const isNearest = !showCompleted && isNearestJob(job, pinned.nearestJobId);
          return (
          <TouchableOpacity
            key={job.id}
            onPress={() => router.push(`/(tabs)/job/${job.id}`)}
            style={{
              backgroundColor: "#fff",
              borderRadius: 12,
              padding: 16,
              marginBottom: 12,
              shadowColor: "#000",
              shadowOffset: { width: 0, height: 1 },
              shadowOpacity: 0.1,
              shadowRadius: 2,
              elevation: 2,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "flex-start",
                marginBottom: 12,
              }}
            >
              <View style={{ flex: 1, marginRight: 12 }}>
                {isNearest && (
                  <View
                    testID="nearest-job-badge"
                    accessibilityLabel="Nearest open job"
                    style={{
                      alignSelf: "flex-start",
                      flexDirection: "row",
                      alignItems: "center",
                      backgroundColor: BLEND.primaryTint,
                      borderWidth: 1,
                      borderColor: BLEND.primaryTintBorder,
                      borderRadius: 9999,
                      paddingHorizontal: 8,
                      paddingVertical: 2,
                      marginBottom: 6,
                    }}
                  >
                    <MapPin size={12} color={BLEND.primary} />
                    <Text style={{ fontSize: 11, fontWeight: "700", color: BLEND.primary, marginLeft: 4 }}>
                      {nearestBadgeLabel(pinned.nearestDistanceMiles)}
                    </Text>
                  </View>
                )}
                <Text
                  style={{
                    fontSize: 16,
                    fontWeight: "600",
                    color: "#111827",
                    marginBottom: 4,
                  }}
                >
                  {job.title}
                </Text>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    marginBottom: 8,
                  }}
                >
                  <User size={14} color="#6B7280" />
                  <Text
                    style={{ fontSize: 14, color: "#6B7280", marginLeft: 6 }}
                  >
                    {job.client_name}
                  </Text>
                </View>
              </View>

              <View style={{ alignItems: "flex-end" }}>
                <View
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 8,
                    backgroundColor: `${getStatusColor(job.status)}20`,
                    marginBottom: 4,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: "600",
                      color: getStatusColor(job.status),
                    }}
                  >
                    {getStatusLabel(job.status)}
                  </Text>
                </View>

                {/* The API's JobSummary has no `priority` (QA B16): show the badge only for a real, non-normal value. */}
                {hasPriorityBadge(job.priority) && (
                  <View
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 2,
                      borderRadius: 6,
                      backgroundColor: `${getPriorityColor(job.priority)}20`,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 10,
                        fontWeight: "600",
                        color: getPriorityColor(job.priority),
                      }}
                    >
                      {job.priority.trim().toUpperCase()}
                    </Text>
                  </View>
                )}
              </View>

              <ChevronRight
                size={20}
                color="#9CA3AF"
                style={{ marginLeft: 8 }}
              />
            </View>

            {job.job_address && (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  marginBottom: 8,
                }}
              >
                <MapPin size={16} color="#6B7280" />
                <Text
                  style={{
                    fontSize: 14,
                    color: "#6B7280",
                    marginLeft: 8,
                    flex: 1,
                  }}
                >
                  {job.job_address}
                  {job.job_city && `, ${job.job_city}`}
                  {job.job_state && `, ${job.job_state}`}
                </Text>
              </View>
            )}

            {job.scheduled_start && (
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                <Calendar size={16} color="#6B7280" />
                <Text style={{ fontSize: 14, color: "#6B7280", marginLeft: 8 }}>
                  {new Date(job.scheduled_start).toLocaleDateString()} at{" "}
                  {new Date(job.scheduled_start).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </Text>
              </View>
            )}

            {job.description && (
              <View
                style={{
                  marginTop: 12,
                  paddingTop: 12,
                  borderTopWidth: 1,
                  borderTopColor: "#F3F4F6",
                }}
              >
                <Text
                  style={{ fontSize: 14, color: "#6B7280", lineHeight: 20 }}
                  numberOfLines={2}
                >
                  {job.description}
                </Text>
              </View>
            )}
          </TouchableOpacity>
          );
        })
      )}

      {hasMore && (
        <TouchableOpacity
          onPress={onLoadMore}
          disabled={loadingMore}
          style={{
            marginTop: 8,
            alignSelf: "center",
            backgroundColor: accent,
            paddingHorizontal: 16,
            paddingVertical: 10,
            borderRadius: 10,
          }}
        >
          <Text style={{ color: "#fff", fontWeight: "700" }}>
            {loadingMore ? "Loading…" : "Load More Jobs"}
          </Text>
        </TouchableOpacity>
      )}
    </ScrollView>
  );
}
