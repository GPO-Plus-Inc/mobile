import { View, Text, TouchableOpacity, Linking } from "react-native";
import { router } from "expo-router";
import {
  Calendar,
  MapPin,
  Navigation as NavigationIcon,
} from "lucide-react-native";
import { BLEND, FONT_FAMILY } from "@/constants/brand";
import { useBrandFont } from "@/theme/fonts";

export function NextJobCard({ nextJob }) {
  const heading = useBrandFont(FONT_FAMILY.heading);
  const buttonFont = useBrandFont(FONT_FAMILY.button);
  const openDirections = (job) => {
    if (!job) return;
    const parts = [job.job_address, job.job_city, job.job_state, job.job_zip]
      .filter(Boolean)
      .join(", ");
    const url = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(parts)}`;
    Linking.openURL(url).catch((e) => console.error("Failed to open maps", e));
  };

  // MQA-10: the whole card opens the job, the same way a job list card does.
  const canOpen = !!nextJob && nextJob.id != null && String(nextJob.id) !== "";
  const openJob = () => {
    if (!canOpen) return;
    router.push(`/(tabs)/job/${nextJob.id}`);
  };

  return (
    <View style={{ paddingHorizontal: 16, marginTop: 12 }}>
      <TouchableOpacity
        testID="next-job-card"
        accessibilityRole={canOpen ? "button" : undefined}
        accessibilityLabel={canOpen ? `Open next job: ${nextJob.title || ""}`.trim() : undefined}
        activeOpacity={canOpen ? 0.7 : 1}
        disabled={!canOpen}
        onPress={openJob}
        style={{
          backgroundColor: "#FFFFFF",
          borderRadius: 16,
          padding: 16,
          borderWidth: 1,
          borderColor: "#E5E7EB",
        }}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <Text style={[{ fontSize: 16, fontWeight: "700", color: "#111827" }, heading]}>
            Next Job
          </Text>
          {nextJob && (
            <TouchableOpacity
              onPress={() => openDirections(nextJob)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                backgroundColor: BLEND.primary,
                paddingVertical: 8,
                paddingHorizontal: 12,
                borderRadius: 10,
              }}
            >
              <NavigationIcon size={16} color="#FFFFFF" />
              <Text
                style={[{ color: "#FFFFFF", fontWeight: "700", marginLeft: 6 }, buttonFont]}
              >
                Directions
              </Text>
            </TouchableOpacity>
          )}
        </View>

        {!nextJob ? (
          <Text style={{ color: "#6B7280", marginTop: 8 }}>
            No upcoming jobs scheduled.
          </Text>
        ) : (
          <View style={{ marginTop: 12 }}>
            <Text style={{ fontSize: 16, fontWeight: "600", color: "#111827" }}>
              {nextJob.title}
            </Text>
            {nextJob.scheduled_start && (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  marginTop: 6,
                }}
              >
                <Calendar size={16} color="#6B7280" />
                <Text style={{ fontSize: 14, color: "#6B7280", marginLeft: 8 }}>
                  {new Date(nextJob.scheduled_start).toLocaleDateString()} at{" "}
                  {new Date(nextJob.scheduled_start).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </Text>
              </View>
            )}
            {nextJob.job_address && (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  marginTop: 6,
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
                  {nextJob.job_address}
                  {nextJob.job_city && `, ${nextJob.job_city}`}
                  {nextJob.job_state && `, ${nextJob.job_state}`}
                </Text>
              </View>
            )}
          </View>
        )}
      </TouchableOpacity>
    </View>
  );
}
