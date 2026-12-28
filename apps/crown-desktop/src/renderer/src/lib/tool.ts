import type { ChatToolActivity } from "@shared/api";

function short(value: string, max = 72): string {
	const clean = value.replace(/\s+/g, " ").trim();
	return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function firstPath(input: unknown): string | undefined {
	if (typeof input === "string") {
		return input;
	}
	const record = asRecord(input);
	if (!record) {
		return undefined;
	}
	if (typeof record.path === "string") {
		return record.path;
	}
	if (typeof record.file_path === "string") {
		return record.file_path;
	}
	const files = Array.isArray(record.files)
		? record.files
		: record.files !== undefined
			? [record.files]
			: undefined;
	for (const entry of files ?? []) {
		if (typeof entry === "string") {
			return entry;
		}
		const item = asRecord(entry);
		if (typeof item?.path === "string") {
			return item.path;
		}
	}
	return undefined;
}

export function formatToolSummary(tool: ChatToolActivity): string {
	const input = asRecord(tool.input);
	switch (tool.toolName) {
		case "read_files": {
			const path = firstPath(tool.input);
			return path ? `Read \`${short(path)}\`` : "Read files";
		}
		case "search_codebase": {
			const query =
				typeof tool.input === "string"
					? tool.input
					: Array.isArray(input?.queries)
						? String(input?.queries[0] ?? "")
						: typeof input?.queries === "string"
							? input.queries
							: "";
			return query
				? `Searched \`${short(query, 48)}\``
				: "Searched the project";
		}
		case "run_commands": {
			const commands = Array.isArray(input?.commands)
				? input.commands
				: input?.commands !== undefined
					? [input.commands]
					: [];
			const first = commands[0];
			const command =
				typeof first === "string"
					? first
					: typeof asRecord(first)?.command === "string"
						? `${asRecord(first)?.command} ${((asRecord(first)?.args as string[]) ?? []).join(" ")}`
						: "";
			return command ? `Ran \`${short(command, 56)}\`` : "Ran a command";
		}
		case "editor":
		case "apply_patch": {
			const path = firstPath(tool.input);
			return path ? `Edited \`${short(path)}\`` : "Edited a file";
		}
		case "fetch_web_content": {
			const url = typeof input?.url === "string" ? input.url : undefined;
			return url ? `Fetched \`${short(url, 56)}\`` : "Fetched a web page";
		}
		case "ask_question":
			return "Asked a question";
		default:
			return tool.toolName;
	}
}

export function formatToolPayload(value: unknown): string {
	if (value === null || value === undefined) {
		return "";
	}
	if (typeof value === "string") {
		return value;
	}
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return String(value);
	}
}
