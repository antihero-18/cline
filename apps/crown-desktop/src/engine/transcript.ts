import { formatDisplayUserInput } from "@cline/shared";
import type { ChatMessage, ChatToolActivity } from "../shared/api";
import { CROWN_PROVIDERS, type ProviderId } from "../shared/providers";

interface ContentBlock {
	type?: string;
	text?: string;
	id?: string;
	name?: string;
	input?: unknown;
	tool_use_id?: string;
	content?: unknown;
	is_error?: boolean;
}

interface RawMessage {
	id?: string;
	role?: string;
	content?: string | ContentBlock[];
	modelInfo?: { id?: string; provider?: string };
}

function turnModel(raw: RawMessage): ChatMessage["model"] {
	const modelId = raw.modelInfo?.id;
	const providerId = raw.modelInfo?.provider;
	if (typeof modelId !== "string" || !modelId.trim()) {
		return undefined;
	}
	const provider = CROWN_PROVIDERS.find((item) => item.id === providerId);
	if (!provider) {
		return undefined;
	}
	return {
		providerId: provider.id as ProviderId,
		providerLabel: provider.label,
		modelId,
		modelName: modelId,
	};
}

function textFromBlocks(blocks: readonly ContentBlock[]): string {
	return blocks
		.filter((block) => block.type === "text" && typeof block.text === "string")
		.map((block) => block.text ?? "")
		.join("\n")
		.trim();
}

/** Turns stored session messages into the chat transcript the renderer shows. */
export function toChatMessages(
	sessionId: string,
	rawMessages: readonly unknown[],
): ChatMessage[] {
	const messages: ChatMessage[] = [];
	const toolsById = new Map<string, ChatToolActivity>();

	rawMessages.forEach((raw, index) => {
		if (!raw || typeof raw !== "object") {
			return;
		}
		const message = raw as RawMessage;
		const id =
			typeof message.id === "string" && message.id.trim()
				? message.id
				: `${sessionId}-m${index}`;
		const blocks: ContentBlock[] =
			typeof message.content === "string"
				? [{ type: "text", text: message.content }]
				: Array.isArray(message.content)
					? (message.content as ContentBlock[])
					: [];

		if (message.role === "assistant") {
			const tools: ChatToolActivity[] = [];
			for (const block of blocks) {
				if (
					block.type === "tool_use" &&
					typeof block.id === "string" &&
					typeof block.name === "string"
				) {
					const tool: ChatToolActivity = {
						callId: block.id,
						toolName: block.name,
						input: block.input,
						status: "done",
					};
					toolsById.set(block.id, tool);
					tools.push(tool);
				}
			}
			const text = textFromBlocks(blocks);
			const model = turnModel(message);
			if (text || tools.length > 0 || model) {
				messages.push({
					id,
					role: "assistant",
					text,
					...(tools.length > 0 ? { tools } : {}),
					...(model ? { model } : {}),
				});
			}
			return;
		}

		if (message.role === "user") {
			for (const block of blocks) {
				if (
					block.type === "tool_result" &&
					typeof block.tool_use_id === "string"
				) {
					const tool = toolsById.get(block.tool_use_id);
					if (tool) {
						const isError = block.is_error === true;
						tool.isError = isError;
						tool.status = isError ? "error" : "done";
						tool.output = block.content;
					}
				}
			}
			const text = textFromBlocks(blocks);
			if (text) {
				messages.push({
					id,
					role: "user",
					text: formatDisplayUserInput(text),
				});
			}
		}
	});

	return messages;
}
