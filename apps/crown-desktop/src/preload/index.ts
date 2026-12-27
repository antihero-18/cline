import { contextBridge, ipcRenderer } from "electron";
import type {
	BootstrapState,
	CrownApi,
	OpenProjectResult,
	ThemePreference,
	ThemeState,
} from "../shared/api";
import { SHELL_CHANNELS } from "../shared/channels";

const api: CrownApi = {
	bootstrap: () =>
		ipcRenderer.invoke(SHELL_CHANNELS.bootstrap) as Promise<BootstrapState>,

	setTheme: (preference: ThemePreference) =>
		ipcRenderer.invoke(
			SHELL_CHANNELS.setTheme,
			preference,
		) as Promise<ThemeState>,

	onThemeChanged: (listener) => {
		const handler = (_event: Electron.IpcRendererEvent, theme: ThemeState) =>
			listener(theme);
		ipcRenderer.on(SHELL_CHANNELS.themeChanged, handler);
		return () => {
			ipcRenderer.removeListener(SHELL_CHANNELS.themeChanged, handler);
		};
	},

	openProjectDialog: () =>
		ipcRenderer.invoke(
			SHELL_CHANNELS.openProjectDialog,
		) as Promise<OpenProjectResult>,

	openRecentProject: (path: string) =>
		ipcRenderer.invoke(
			SHELL_CHANNELS.openRecentProject,
			path,
		) as Promise<OpenProjectResult>,
};

contextBridge.exposeInMainWorld("crown", api);
