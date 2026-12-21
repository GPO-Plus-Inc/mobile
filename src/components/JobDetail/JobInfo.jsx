import { View, Text } from "react-native";
import { User, MapPin, Calendar } from "lucide-react-native";

export function JobInfo({ job }) {
  return (
    <View
      style={{
        backgroundColor: "#fff",
        borderRadius: 12,
        // vc16: slightly tighter card padding and gap.
        padding: 12,
        marginBottom: 12,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          marginBottom: 12,
        }}
      >
        <User size={16} color="#6B7280" />
        <Text style={{ fontSize: 14, color: "#6B7280", marginLeft: 8 }}>
          {job.client_name}
        </Text>
      </View>

      {job.job_address && (
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            marginBottom: 12,
          }}
        >
          <MapPin size={16} color="#6B7280" style={{ marginTop: 2 }} />
          <Text
            style={{
              fontSize: 14,
              color: "#6B7280",
              marginLeft: 8,
              flex: 1,
            }}
          >
            {job.job_address}
            {job.job_city && (
              <>
                {"\n"}
                {job.job_city}
                {job.job_state && `, ${job.job_state}`}
                {job.job_zip && ` ${job.job_zip}`}
              </>
            )}
          </Text>
        </View>
      )}

      {job.scheduled_start && (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            marginBottom: 12,
          }}
        >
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
        <View style={{ marginTop: 8 }}>
          <Text style={{ fontSize: 14, color: "#374151", lineHeight: 20 }}>
            {job.description}
          </Text>
        </View>
      )}
    </View>
  );
}
