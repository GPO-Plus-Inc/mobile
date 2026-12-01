import { View, Text, TouchableOpacity } from "react-native";
import { CheckSquare, Square } from "lucide-react-native";

export function ChecklistSection({ checklist, onToggleItem }) {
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
        return (
        <TouchableOpacity
          key={item._id || item.id || index}
          onPress={() => !isSection && onToggleItem(index)}
          disabled={isSection}
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingVertical: 12,
            borderBottomWidth: index < checklist.items.length - 1 ? 1 : 0,
            borderBottomColor: "#F3F4F6",
          }}
        >
          {isSection ? null : item.completed ? (
            <CheckSquare size={20} color="#10B981" />
          ) : (
            <Square size={20} color="#9CA3AF" />
          )}
          <Text
            style={{
              fontSize: isSection ? 14 : 14,
              fontWeight: isSection ? "600" : "400",
              color: isSection
                ? "#374151"
                : item.completed
                  ? "#10B981"
                  : "#374151",
              marginLeft: isSection ? 0 : 12,
              flex: 1,
              textDecorationLine:
                !isSection && item.completed ? "line-through" : "none",
            }}
          >
            {item.title}
          </Text>
        </TouchableOpacity>
        );
      })}
    </View>
  );
}
