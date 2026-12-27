import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, Menu } from "electron";
import type { ResolvedTheme } from "../shared/api";

const MAIN_DIR = fileURLToPath(new URL(".", import.meta.url));

export function createMainWindow(theme: ResolvedTheme): BrowserWindow {
	Menu.setApplicationMenu(null);

	const window = new BrowserWindow({
		width: 1280,
		height: 820,
		minWidth: 900,
		minHeight: 600,
		show: false,
		backgroundColor: theme === "dark" ? "#0F1012" : "#FAFAF9",
		title: "Crown",
		webPreferences: {
			preload: join(MAIN_DIR, "../preload/index.cjs"),
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			nodeIntegrationInWorker: false,
			nodeIntegrationInSubFrames: false,
			webSecurity: true,
			allowRunningInsecureContent: false,
			experimentalFeatures: false,
			webviewTag: false,
			spellcheck: false,
		},
	});

	window.once("ready-to-show", () => {
		window.show();
	});

	const devServerUrl = process.env.ELECTRON_RENDERER_URL;
	if (devServerUrl) {
		void window.loadURL(devServerUrl);
	} else {
		void window.loadFile(join(MAIN_DIR, "../renderer/index.html"));
	}

	return window;
}
