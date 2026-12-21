// Tree-sitter AST Structure Outline powered by `crates/gitcrest-syntax`.
// Clicking any changed symbol jumps `<NativeDiffView />` straight to its anchor line.

import { Scroll, Text, View } from "nsh";
import type { StructureOutlineItemDto } from "../../api/native";
import { Badge } from "../../components";
import { palette } from "../../theme/tokens";

export interface StructureOutlineProps {
  items: () => readonly StructureOutlineItemDto[];
  onSelectLine: (line: number) => void;
}

export function StructureOutline(props: StructureOutlineProps) {
  return (
    <View
      class={() =>
        `w-60 border-l ${palette().border} ${palette().surface} flex-col min-h-0`
      }
    >
      <View
        class={() =>
          `flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().surfaceSoft}`
        }
      >
        <Text class={() => `text-[11px] font-semibold ${palette().textSecondary}`}>
          Code Structure Outline
        </Text>
        <Badge label={() => String(props.items().length)} tone="accent" />
      </View>

      <Scroll class="flex-1 min-h-0">
        {() => {
          const list = props.items();
          if (list.length === 0) {
            return (
              <View class="p-4 items-center">
                <Text class={() => `text-[11px] ${palette().textMuted}`}>
                  No AST symbols detected for this diff.
                </Text>
              </View>
            );
          }
          return list.map((item) => {
            const padLeft = Math.min(item.depth, 4) * 10 + 10;
            const tone =
              item.status === "added"
                ? "success"
                : item.status === "removed"
                  ? "danger"
                  : "accent";
            return (
              <View
                key={item.id}
                onPress={() => {
                  if (item.anchorLine > 0) props.onSelectLine(item.anchorLine);
                }}
                style={{ paddingLeft: padLeft }}
                class={() =>
                  `flex-row items-center justify-between pr-2.5 py-1.5 border-b ${palette().border} gap-1.5`
                }
              >
                <View class="flex-col flex-1 min-w-0">
                  <View class="flex-row items-center gap-1">
                    <Text class={() => `text-[10px] font-mono ${palette().textMuted}`}>
                      {item.kind.slice(0, 4)}
                    </Text>
                    <Text class={() => `text-xs font-medium ${palette().text}`}>{item.name}</Text>
                  </View>
                  <Text class={() => `text-[10px] font-mono ${palette().textMuted}`}>
                    {item.anchorLine > 0
                      ? `L${item.anchorLine}${item.detail ? ` · ${item.detail}` : ""}`
                      : item.detail || `${item.atomCount} changes`}
                  </Text>
                </View>
                <Badge label={item.status[0]?.toUpperCase() ?? "M"} tone={tone} />
              </View>
            );
          });
        }}
      </Scroll>
    </View>
  );
}
