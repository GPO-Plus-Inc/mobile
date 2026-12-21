import { View, Text, TouchableOpacity } from "react-native";
import { CheckSquare, Square } from "lucide-react-native";
import { checklistItemServerId } from "@/api/v1";
import { BLEND } from "@/constants/brand";

// readOnly: the role cannot edit (API would 403), so rows are plain, non-pressable.
// locked: the server refused checklist writes for this job (409 JOB_CLOSED, or the job is
// Completed/Cancelled), so rows are read-only the same way.
export function ChecklistSection({ checklist, onToggleItem, readOnly: roleReadOnly = false, locked = false }) {
  const readOnly = roleReadOnly || locked;
  if (!checklist || !checklist.items || checklist.items.length === 0) {
    return null;
  }

  return (
    <View
      style={{
        backgroundColor: "#fff",
        borderRadius: 12,
        padding: 16,
        marginBottom: 16,
      }}
    >
      <Text
        style={{
          fontSize: 16,
          fontWeight: "600",
          color: "#374151",
          marginBottom: 16,
        }}
      >
        Checklist
      </Text>

      {checklist.items.map((item, index) => {
        const isSection = item.type === "section";
        const itemId = checklistItemServerId(item);
        const canToggle = !isSection && itemId !== undefined;
        const isOptional = !isSection && item.required === false;
        return (
        <TouchableOpacity
          key={itemId !== undefined ? itemId : `no-id-${index}`}
          onPress={() => canToggle && !readOnly && onToggleItem(itemId)}
          disabled={!canToggle || readOnly}
          activeOpacity={readOnly ? 1 : 0.2}
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingVertical: 12,
            borderBottomWidth: index < checklist.items.length - 1 ? 1 : 0,
            borderBottomColor: "#F3F4F6",
          }}
        >
          {isSection ? null : item.completed ? (
            <CheckSquare size={20} color={BLEND.primary} />
          ) : (
            <Square size={20} color="#9CA3AF" />
          )}
          <View style={{ flex: 1, marginLeft: isSection ? 0 : 12 }}>
            <Text
              style={{
                fontSize: 14,
                fontWeight: isSection ? "600" : "400",
                color: isSection
                  ? "#374151"
                  : item.completed
                    ? BLEND.primary
                    : "#374151",
                textDecorationLine:
                  !isSection && item.completed ? "line-through" : "none",
              }}
            >
              {item.title}
            </Text>
            {isOptional ? (
              <Text
                accessibilityLabel="Optional checklist item"
                style={{ fontSize: 12, color: "#6B7280", marginTop: 2 }}
              >
                Optional
              </Text>
            ) : null}
          </View>
        </TouchableOpacity>
        );
      })}
    </View>
  );
}
