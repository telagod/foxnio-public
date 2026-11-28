import type { AssistantContentBlock, AssistantMessage, ThinkingContent } from "./types";

interface DisplayOptions {
  isStreaming?: boolean;
}

export function isEmptyThinkingBlock(block: AssistantContentBlock, options: DisplayOptions = {}): block is ThinkingContent {
  return block.type === "thinking" && !block.deferred && !options.isStreaming && block.thinking.trim() === "";
}

/** Reply content (non-blank text or an image), as opposed to thinking and tool activity. */
export function isReplyBlock(block: AssistantContentBlock): boolean {
  return block.type === "image" || (block.type === "text" && block.text.trim().length > 0);
}

export const USER_MESSAGE_PREVIEW_LINES = 3;

/** Count non-empty content lines in a prompt for collapsed expansion hints. */
export function countEffectivePromptLines(text: string): number {
  if (!text) return 0;
  let count = 0;
  for (const line of text.split("\n")) {
    if (line.trim().length > 0) count += 1;
  }
  return count;
}

/** Remaining non-empty lines hidden beyond the default 3-line user preview. */
export function remainingCollapsedPromptLines(
  text: string,
  previewLines = USER_MESSAGE_PREVIEW_LINES,
): number {
  return Math.max(0, countEffectivePromptLines(text) - previewLines);
}

export function getDisplayableAssistantBlocks(
  message: AssistantMessage,
  options: DisplayOptions = {},
): AssistantContentBlock[] {
  return (message.content ?? []).filter((block) => !isEmptyThinkingBlock(block, options));
}
