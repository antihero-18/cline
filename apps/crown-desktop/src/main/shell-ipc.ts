import { basename } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, nativeTheme } from "electron";
import type {
	OpenProjectResult,
	ThemePreference,
	ThemeState,
} from "../shared/api";
import { SHELL_CHANNELS } from "../shared/channels";
import { projectPathSchema, themePreferenceSchema } from "../shared/ipc";
import { addRecent, saveSettings, type UiSettings } from "./settings";

function resolveTheme(preference: ThemePreference): "light" | "dark" {
	if (preference === "system") {
		return nativeTheme.shouldUseDarkColors ? "dark" : "light";
	}
	return preference;
}

function currentTheme(settings: UiSettings): ThemeState {
	return { preference: settings.theme, resolved: resolveTheme(settings.theme) };
}

function broadcastTheme(theme: ThemeState): void {
	for (const window of BrowserWindow.getAllWindows()) {
		if (!window.isDestroyed()) {
			window.setBackgroundColor(
				theme.resolved === "dark" ? "#0F1012" : "#FAFAF9",
			);
			window.webContents.send(SHELL_CHANNELS.themeChanged, theme);
		}
	}
}

export function registerShellIpc(
	crownDir: string,
	settings: UiSettings,
): { onNativeThemeUpdated: () => void } {
	nativeTheme.themeSource = settings.theme;

	ipcMain.handle(SHELL_CHANNELS.bootstrap, () => ({
		appInfo: { version: app.getVersion() },
		theme: currentTheme(settings),
		recents: settings.recents,
	}));

	ipcMain.handle(SHELL_CHANNELS.setTheme, async (_event, input: unknown) => {
		const preference = themePreferenceSchema.parse(input);
		settings.theme = preference;
		nativeTheme.themeSource = preference;
		await saveSettings(crownDir, settings);
		const theme = currentTheme(settings);
		broadcastTheme(theme);
		return theme;
	});

	ipcMain.handle(
		SHELL_CHANNELS.openProjectDialog,
		async (event): Promise<OpenProjectResult> => {
			const window = BrowserWindow.fromWebContents(event.sender);
			const options = {
				title: "Open folder",
				properties: ["openDirectory" as const],
			};
			const result = window
				? await dialog.showOpenDialog(window, options)
				: await dialog.showOpenDialog(options);
			const folder = result.filePaths[0];
			if (result.canceled || !folder) {
				return { canceled: true, recents: settings.recents };
			}
			settings.recents = addRecent(settings.recents, folder);
			await saveSettings(crownDir, settings);
			const project = settings.recents[0];
			return { canceled: false, project, recents: settings.recents };
		},
	);

	ipcMain.handle(
		SHELL_CHANNELS.openRecentProject,
		async (_event, input: unknown): Promise<OpenProjectResult> => {
			const projectPath = projectPathSchema.parse(input);
			const known = settings.recents.find(
				(recent) => recent.path === projectPath,
			);
			if (!known) {
				throw new Error(`Unknown recent project: ${basename(projectPath)}`);
			}
			settings.recents = addRecent(settings.recents, projectPath);
			await saveSettings(crownDir, settings);
			return {
				canceled: false,
				project: settings.recents[0],
				recents: settings.recents,
			};
		},
	);

	return {
		onNativeThemeUpdated: () => {
			if (settings.theme === "system") {
				broadcastTheme(currentTheme(settings));
			}
		},
	};
}
