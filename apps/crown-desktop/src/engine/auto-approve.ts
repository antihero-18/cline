import { lstat, realpath } from "node:fs/promises";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
} from "node:path";

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

/** Returns the target paths for an editor or apply_patch call, or null if they cannot be read. */
export function toolTargetPaths(
	toolName: string,
	input: unknown,
): string[] | null {
	if (toolName === "editor") {
		const record = asRecord(input);
		return typeof record?.path === "string" && record.path.trim()
			? [record.path]
			: null;
	}
	if (toolName === "apply_patch") {
		const record = asRecord(input);
		const patch =
			typeof input === "string"
				? input
				: typeof record?.input === "string"
					? record.input
					: null;
		if (!patch) {
			return null;
		}
		const paths: string[] = [];
		for (const rawLine of patch.split("\n")) {
			const line = rawLine.replace(/\r$/, "");
			const file = line.match(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/)?.[1];
			if (file?.trim()) {
				paths.push(file.trim());
			}
			const move = line.match(/^\*\*\* Move to: (.+)$/)?.[1];
			if (move?.trim()) {
				paths.push(move.trim());
			}
		}
		return paths.length > 0 ? paths : null;
	}
	return null;
}

/**
 * Resolves a path through symlinks and junctions, including when the final
 * file does not exist yet. Returns null when any parent cannot be resolved.
 */
async function resolveRealPath(target: string): Promise<string | null> {
	let current = target;
	const tail: string[] = [];
	while (true) {
		try {
			const info = await lstat(current);
			if (!info) {
				return null;
			}
			const real = await realpath(current);
			return tail.length > 0 ? join(real, ...tail.reverse()) : real;
		} catch (error) {
			const code = (error as { code?: string }).code;
			if (code !== "ENOENT" && code !== "ENOTDIR") {
				return null;
			}
			const parent = dirname(current);
			if (parent === current) {
				return null;
			}
			tail.push(basename(current));
			current = parent;
		}
	}
}

function isInside(root: string, candidate: string): boolean {
	const fold =
		process.platform === "win32"
			? (value: string) => value.toLowerCase()
			: (value: string) => value;
	const rel = relative(fold(root), fold(candidate));
	if (rel === "") {
		return true;
	}
	return !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * Auto mode approves an editor or apply_patch call only when every target path
 * resolves inside the project folder after following symlinks and junctions.
 */
export async function allTargetsInsideProject(
	projectPath: string,
	toolName: string,
	input: unknown,
): Promise<boolean> {
	if (toolName !== "editor" && toolName !== "apply_patch") {
		return false;
	}
	const paths = toolTargetPaths(toolName, input);
	if (!paths) {
		return false;
	}
	const root = await resolveRealPath(resolve(projectPath));
	if (!root) {
		return false;
	}
	for (const target of paths) {
		const absolute = isAbsolute(target)
			? resolve(target)
			: resolve(resolve(projectPath), target);
		const real = await resolveRealPath(absolute);
		if (!real || !isInside(root, real)) {
			return false;
		}
	}
	return true;
}
