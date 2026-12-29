export interface ApprovalLine {
	kind: "context" | "added" | "removed" | "header";
	text: string;
}

export type ApprovalBody =
	| { kind: "commands"; commands: string[]; folder: string }
	| {
			kind: "edit";
			path: string;
			removed: string[];
			added: string[];
			insertLine?: number;
	  }
	| { kind: "patch"; paths: string[]; lines: ApprovalLine[] }
	| { kind: "web"; requests: Array<{ url: string; prompt: string }> }
	| { kind: "tool"; toolName: string; args: string };

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function pretty(value: unknown): string {
	if (typeof value === "string") {
		return value;
	}
	try {
		return JSON.stringify(value ?? null, null, 2) ?? String(value);
	} catch {
		return String(value);
	}
}

function commandStrings(input: unknown): string[] {
	if (typeof input === "string") {
		return [input];
	}
	if (Array.isArray(input)) {
		return input.flatMap(commandStrings);
	}
	const record = asRecord(input);
	if (!record) {
		return [];
	}
	if (typeof record.command === "string") {
		const args = Array.isArray(record.args) ? record.args.map(String) : [];
		return [[record.command, ...args].join(" ")];
	}
	if (record.commands !== undefined) {
		return commandStrings(record.commands);
	}
	if (typeof record.cmd === "string") {
		return [record.cmd];
	}
	return [];
}

function patchBody(input: unknown): ApprovalBody {
	const record = asRecord(input);
	const patch =
		typeof input === "string"
			? input
			: typeof record?.input === "string"
				? record.input
				: "";
	const paths: string[] = [];
	const lines: ApprovalLine[] = [];
	for (const line of patch.split("\n")) {
		const file = line.match(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/)?.[1];
		if (file) {
			paths.push(file.trim());
		}
		const move = line.match(/^\*\*\* Move to: (.+)$/)?.[1];
		if (move) {
			paths.push(`move to ${move.trim()}`);
		}
		let kind: ApprovalLine["kind"] = "context";
		if (line.startsWith("+")) {
			kind = "added";
		} else if (line.startsWith("-")) {
			kind = "removed";
		} else if (line.startsWith("***")) {
			kind = "header";
		}
		lines.push({ kind, text: line });
	}
	return { kind: "patch", paths, lines };
}

export function approvalTitle(toolName: string): string {
	switch (toolName) {
		case "run_commands":
			return "Connor wants to run a command";
		case "editor":
		case "apply_patch":
			return "Connor wants to edit a file";
		case "fetch_web_content":
			return "Connor wants to fetch web content";
		default:
			if (/github/i.test(toolName)) {
				return "Connor wants to use GitHub";
			}
			return `Connor wants to use ${toolName}`;
	}
}

export function approvalBody(
	toolName: string,
	input: unknown,
	folder: string,
): ApprovalBody {
	const record = asRecord(input);
	switch (toolName) {
		case "run_commands":
			return {
				kind: "commands",
				commands:
					commandStrings(input).length > 0
						? commandStrings(input)
						: [pretty(input)],
				folder,
			};
		case "editor": {
			const oldText =
				typeof record?.old_text === "string" ? record.old_text : "";
			const newText =
				typeof record?.new_text === "string" ? record.new_text : "";
			return {
				kind: "edit",
				path: typeof record?.path === "string" ? record.path : "",
				removed: oldText.length > 0 ? oldText.split("\n") : [],
				added: newText.length > 0 ? newText.split("\n") : [],
				insertLine:
					typeof record?.insert_line === "number"
						? record.insert_line
						: undefined,
			};
		}
		case "apply_patch":
			return patchBody(input);
		case "fetch_web_content": {
			const raw = Array.isArray(record?.requests)
				? record.requests
				: record?.url !== undefined
					? [record]
					: [];
			const requests = raw.flatMap((entry) => {
				const item = asRecord(entry);
				if (typeof item?.url !== "string") {
					return [];
				}
				return [
					{
						url: item.url,
						prompt: typeof item.prompt === "string" ? item.prompt : "",
					},
				];
			});
			return requests.length > 0
				? { kind: "web", requests }
				: { kind: "tool", toolName, args: pretty(input) };
		}
		default:
			return { kind: "tool", toolName, args: pretty(input) };
	}
}
