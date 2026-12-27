import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import type { RecentProject, ThemePreference } from "../shared/api";
import { projectPathSchema, themePreferenceSchema } from "../shared/ipc";

export interface UiSettings {
	theme: ThemePreference;
	recents: RecentProject[];
}

const recentProjectSchema = z.object({
	path: projectPathSchema,
	name: z.string().min(1).max(255),
	lastOpenedAt: z.string().min(1).max(64),
});

const uiSettingsSchema = z.object({
	theme: themePreferenceSchema,
	recents: z.array(recentProjectSchema).max(8),
});

const DEFAULT_SETTINGS: UiSettings = { theme: "dark", recents: [] };
const MAX_RECENTS = 8;

function settingsFile(crownDir: string): string {
	return join(crownDir, "ui-settings.json");
}

export async function loadSettings(crownDir: string): Promise<UiSettings> {
	try {
		const raw = await readFile(settingsFile(crownDir), "utf8");
		const parsed = uiSettingsSchema.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data : DEFAULT_SETTINGS;
	} catch {
		return DEFAULT_SETTINGS;
	}
}

export async function saveSettings(
	crownDir: string,
	settings: UiSettings,
): Promise<void> {
	await mkdir(crownDir, { recursive: true, mode: 0o700 });
	await writeFile(
		settingsFile(crownDir),
		`${JSON.stringify(settings, null, "\t")}\n`,
		{ mode: 0o600 },
	);
}

export function addRecent(
	recents: RecentProject[],
	projectPath: string,
): RecentProject[] {
	const project: RecentProject = {
		path: projectPath,
		name: basename(projectPath) || projectPath,
		lastOpenedAt: new Date().toISOString(),
	};
	return [
		project,
		...recents.filter((recent) => recent.path !== projectPath),
	].slice(0, MAX_RECENTS);
}
