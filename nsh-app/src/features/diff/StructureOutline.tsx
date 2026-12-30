// Tree-sitter AST Structure Outline matching v0.1.13 `.structureOutline`.

import { Scroll, Text, View } from "nsh";
import type { StructureOutlineItemDto } from "../../api/native";
import { Badge, IconButton } from "../../components";
import { uiText } from "../../domain/i18n";
import { palette } from "../../theme/tokens";

export interface StructureOutlineProps {
  items: () => readonly StructureOutlineItemDto[];
  onSelectLine: (line: number) => void;
  onClose?: () => void;
  side?: "left" | "right";
}

export function StructureOutline(props: StructureOutlineProps) {
  const borderEdge = props.side === "right" ? "border-l" : "border-r";
  return (
    <View
      class={`w-[260px] shrink-0 ${borderEdge} ${palette().border} ${palette().surfaceRaised} flex-col min-h-0`}
    >
      <View
        class={`h-[36px] flex-row items-center justify-between px-3 border-b ${palette().border}`}
      >
        <View class="flex-row items-center gap-2">
          <Text class={`text-[12px] font-semibold ${palette().text}`}>
            {() => uiText("代码结构", "Code structure")}
          </Text>
          <Badge label={() => String(props.items().length)} tone="accent" />
        </View>
        {props.onClose ? (
          <IconButton svgIcon="close" iconSize={13} size="xs" onPress={props.onClose} />
        ) : null}
      </View>

      <Scroll smoothWheel class="flex-1 min-h-0 p-1.5">
        {() => {
          const list = props.items();
          if (list.length === 0) {
            return (
              <View class="p-3">
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() => uiText("未检测到变更的代码符号。", "No changed code symbols detected.")}
                </Text>
              </View>
            );
          }
          return list.map((item) => {
            const padLeft = Math.min(item.depth, 4) * 10 + 8;
            const statusColor =
              item.status === "added"
                ? palette().successText
                : item.status === "removed"
                  ? palette().dangerText
                  : palette().warningText;
            const statusChar =
              item.status === "added" ? "+" : item.status === "removed" ? "−" : "•";
            return (
              <View
                onPress={() => {
                  if (item.anchorLine > 0) props.onSelectLine(item.anchorLine);
                }}
                style={{ paddingLeft: padLeft }}
                class={`flex-row items-center justify-between pr-2 py-1.5 rounded-[4px] gap-1.5 cursor-pointer ${palette().hoverSoft}`}
              >
                <View class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden">
                  <Text class={`text-[12px] font-bold w-3 shrink-0 ${statusColor}`}>{statusChar}</Text>
                  <Text class={`text-[12px] shrink-0 ${palette().textMuted}`}>
                    {item.kind.slice(0, 4)}
                  </Text>
                  <Text
                    class={`text-[12px] font-mono truncate flex-1 min-w-0 ${
                      item.status === "removed" ? `line-through ${palette().textMuted}` : palette().text
                    }`}
                  >
                    {item.name}
                  </Text>
                </View>
                {item.anchorLine > 0 ? (
                  <Text class={`text-[12px] font-mono shrink-0 ${palette().textMuted}`}>
                    L{item.anchorLine}
                  </Text>
                ) : null}
              </View>
            );
          });
        }}
      </Scroll>
    </View>
  );
}
