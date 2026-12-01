import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  FlatList,
} from "react-native";
import {
  Clock,
  ChevronDown,
  Activity,
  Play,
  Square,
  Pause,
  Camera,
  Scan,
  Package,
  Edit3,
  CheckSquare,
  RefreshCw,
  FileText,
  Receipt,
  Share2,
  MessageSquare,
  MapPin,
} from "lucide-react-native";
import { useState } from "react";
import { filterActivityMetadata } from "@/utils/activityMetadata";

// Map icon names to components
const iconMap = {
  Play,
  Square,
  Pause,
  Camera,
  Scan,
  Package,
  Edit3,
  CheckSquare,
  RefreshCw,
  FileText,
  Receipt,
  Share2,
  MessageSquare,
  MapPin,
  Activity,
};

export function ActivityTimeline({
  activities = [],
  loading = false,
  loadingMore = false,
  hasMore = false,
  totalCount = 0,
  onLoadMore,
  onRefresh,
  formatActivityTime,
  getActivityDisplay,
  refreshing = false,
}) {
  const [expanded, setExpanded] = useState(false);

  const renderActivityItem = ({ item, index }) => {
    const display = getActivityDisplay(item.activity_type);
    const IconComponent = iconMap[display.icon] || Activity;
    const isLast = index === activities.length - 1;
    const metadataEntries = Object.entries(
      filterActivityMetadata(item.metadata),
    );

    return (
      <View style={{ flexDirection: "row", marginBottom: isLast ? 0 : 16 }}>
        {/* Timeline line */}
        <View style={{ alignItems: "center", marginRight: 16 }}>
          <View
            style={{
              width: 32,
              height: 32,
              borderRadius: 16,
              backgroundColor: display.color,
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <IconComponent size={16} color="white" />
          </View>
          {!isLast && (
            <View
              style={{
                width: 2,
                backgroundColor: "#E5E7EB",
                flex: 1,
                marginTop: 8,
              }}
            />
          )}
        </View>

        {/* Activity content */}
        <View style={{ flex: 1, paddingBottom: isLast ? 0 : 8 }}>
          <View
            style={{
              backgroundColor: "white",
              borderRadius: 12,
              padding: 16,
              borderWidth: 1,
              borderColor: "#F3F4F6",
            }}
          >
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "flex-start",
                marginBottom: 8,
              }}
            >
              <Text
                style={{
                  fontSize: 14,
                  fontWeight: "600",
                  color: "#111827",
                  flex: 1,
                }}
              >
                {display.label}
              </Text>
              <Text
                style={{
                  fontSize: 12,
                  color: "#6B7280",
                  marginLeft: 8,
                }}
              >
                {formatActivityTime(item.timestamp_occurred)}
              </Text>
            </View>

            <Text
              style={{
                fontSize: 14,
                color: "#374151",
                marginBottom: 8,
              }}
            >
              {item.activity_description}
            </Text>

            {item.user_name && (
              <Text
                style={{
                  fontSize: 12,
                  color: "#6B7280",
                }}
              >
                by {item.user_name}
              </Text>
            )}

            {/* Show allowlisted metadata only (no Zoho/billing fields in v1) */}
            {metadataEntries.length > 0 && (
              <View
                style={{
                  marginTop: 8,
                  padding: 8,
                  backgroundColor: "#F9FAFB",
                  borderRadius: 6,
                }}
              >
                {metadataEntries.map(([key, value], idx) => (
                  <Text
                    key={key}
                    style={{
                      fontSize: 11,
                      color: "#6B7280",
                      marginBottom: idx === metadataEntries.length - 1 ? 0 : 2,
                    }}
                  >
                    {key}:{" "}
                    {typeof value === "object"
                      ? JSON.stringify(value)
                      : String(value)}
                  </Text>
                ))}
              </View>
            )}

            {/* Show duration if available */}
            {item.duration_seconds > 0 && (
              <View
                style={{
                  marginTop: 8,
                  flexDirection: "row",
                  alignItems: "center",
                }}
              >
                <Clock size={12} color="#6B7280" />
                <Text
                  style={{
                    fontSize: 12,
                    color: "#6B7280",
                    marginLeft: 4,
                  }}
                >
                  Duration: {Math.floor(item.duration_seconds / 60)}m{" "}
                  {item.duration_seconds % 60}s
                </Text>
              </View>
            )}
          </View>
        </View>
      </View>
    );
  };

  const renderFooter = () => {
    if (!hasMore) return null;

    return (
      <TouchableOpacity
        onPress={onLoadMore}
        disabled={loadingMore}
        style={{
          padding: 16,
          alignItems: "center",
          marginTop: 8,
        }}
      >
        {loadingMore ? (
          <ActivityIndicator size="small" color="#3B82F6" />
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Text style={{ fontSize: 14, color: "#3B82F6", marginRight: 4 }}>
              Load more activities
            </Text>
            <ChevronDown size={14} color="#3B82F6" />
          </View>
        )}
      </TouchableOpacity>
    );
  };

  if (loading && activities.length === 0) {
    return (
      <View
        style={{
          backgroundColor: "white",
          marginTop: 24,
          marginBottom: 16,
          borderRadius: 16,
          padding: 20,
          borderWidth: 1,
          borderColor: "#E5E7EB",
          alignItems: "center",
        }}
      >
        <ActivityIndicator size="large" color="#3B82F6" />
        <Text
          style={{
            marginTop: 12,
            fontSize: 14,
            color: "#6B7280",
          }}
        >
          Loading activity timeline...
        </Text>
      </View>
    );
  }

  return (
    <View
      style={{
        backgroundColor: "white",
        marginTop: 24,
        marginBottom: 16,
        borderRadius: 16,
        padding: 20,
        borderWidth: 1,
        borderColor: "#E5E7EB",
      }}
    >
      {/* Header */}
      <TouchableOpacity
        onPress={() => setExpanded(!expanded)}
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: expanded ? 20 : 0,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Activity size={20} color="#374151" />
          <Text
            style={{
              fontSize: 18,
              fontWeight: "600",
              color: "#374151",
              marginLeft: 8,
            }}
          >
            Activity Timeline
          </Text>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Text
            style={{
              fontSize: 12,
              color: "#6B7280",
              backgroundColor: "#F3F4F6",
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 8,
              marginRight: 8,
            }}
          >
            {totalCount} activities
          </Text>
          <ChevronDown
            size={20}
            color="#6B7280"
            style={{
              transform: [{ rotate: expanded ? "180deg" : "0deg" }],
            }}
          />
        </View>
      </TouchableOpacity>

      {expanded && (
        <>
          {activities.length === 0 ? (
            <View
              style={{
                alignItems: "center",
                padding: 24,
              }}
            >
              <Activity size={32} color="#9CA3AF" />
              <Text
                style={{
                  fontSize: 16,
                  color: "#6B7280",
                  marginTop: 8,
                  textAlign: "center",
                }}
              >
                No activities yet
              </Text>
              <Text
                style={{
                  fontSize: 14,
                  color: "#9CA3AF",
                  marginTop: 4,
                  textAlign: "center",
                }}
              >
                Activities will appear here as you work on this job
              </Text>
            </View>
          ) : (
            <FlatList
              data={activities}
              renderItem={renderActivityItem}
              keyExtractor={(item) => item.id.toString()}
              showsVerticalScrollIndicator={false}
              scrollEnabled={false}
              ListFooterComponent={renderFooter}
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={onRefresh}
                  colors={["#3B82F6"]}
                />
              }
            />
          )}
        </>
      )}
    </View>
  );
}
