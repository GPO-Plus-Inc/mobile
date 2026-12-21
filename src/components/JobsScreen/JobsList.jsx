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
import { activeQueueJobs } from "@/utils/todaysQueue";
import { useAuthStore } from "@/utils/auth/store";
import { normalizeRole } from "@/utils/staffAccess";

// A badge only for a non-empty string that is not "normal" (case-insensitive). Missing / null / non-string -> none.
export function hasPriorityBadge(priority) {
  return (
    typeof priority === "string" &&
    priority.trim() !== "" &&
    priority.trim().toLowerCase() !== "normal"
  );
}

// QA #74 M-2: roles whose Today's Jobs is an active work queue.
const FIELD_QUEUE_ROLES = new Set(["technician", "dsd driver"]);

export function JobsList({
  jobs,
  refreshing,
  onRefresh,
  insets,
  accent = BLEND.primary,
  hasMore = false,
  onLoadMore,
  loadingMore,
}) {
  // MQA-17: for field roles (Technician, DSD Driver) completed and canceled jobs drop out of
  // Today's Jobs (the active queue). QA #74 M-2: office roles (Dispatch Manager, Admin, ...) keep
  // seeing every job, including completed and canceled ones, in their company / office view.
  const userRole = useAuthStore((s) => s.user?.role);
  const fieldRole = FIELD_QUEUE_ROLES.has(normalizeRole(userRole));
  const queueJobs = fieldRole ? activeQueueJobs(jobs) : Array.isArray(jobs) ? jobs : [];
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
            No jobs assigned yet
          </Text>
          <Text
            style={{
              fontSize: 14,
              color: "#9CA3AF",
              marginTop: 8,
              textAlign: "center",
            }}
          >
            Check back later for new assignments
          </Text>
        </View>
      ) : (
        queueJobs.map((job) => (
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
        ))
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
