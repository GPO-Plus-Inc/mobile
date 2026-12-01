import { View, Text, TouchableOpacity } from "react-native";
import { CheckSquare, Square } from "lucide-react-native";

// readOnly: the role cannot edit (API would 403), so rows are plain, non-pressable.
export function ChecklistSection({ checklist, onToggleItem, readOnly = false }) {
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

      {checklist.items.map((item, index) => (
        <TouchableOpacity
          key={index}
          disabled={readOnly}
          activeOpacity={readOnly ? 1 : 0.2}
          onPress={() => { if (!readOnly) onToggleItem(index); }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingVertical: 12,
            borderBottomWidth: index < checklist.items.length - 1 ? 1 : 0,
            borderBottomColor: "#F3F4F6",
          }}
        >
          {item.completed ? (
            <CheckSquare size={20} color="#10B981" />
          ) : (
            <Square size={20} color="#9CA3AF" />
          )}
          <Text
            style={{
              fontSize: 14,
              color: item.completed ? "#10B981" : "#374151",
              marginLeft: 12,
              flex: 1,
              textDecorationLine: item.completed ? "line-through" : "none",
            }}
          >
            {item.title}
          </Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}
