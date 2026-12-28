import { app, BrowserWindow, nativeTheme } from "electron";
import { startEngineBridge } from "./engine-bridge";
import { registerEngineIpc } from "./engine-ipc";
import { applyCrownDataEnvironment } from "./paths";
import { registerProviderIpc } from "./provider-ipc";
import { createProviderService } from "./providers";
import { guardWebContents, lockDownSession } from "./security";
import { loadSettings } from "./settings";
import { registerShellIpc } from "./shell-ipc";
import { createMainWindow } from "./window";

const paths = applyCrownDataEnvironment();
app.setName("Crown");
guardWebContents();

app.whenReady().then(async () => {
	lockDownSession();
	const settings = await loadSettings(paths.crownDir);
	const shell = registerShellIpc(paths.crownDir, settings);
	nativeTheme.on("updated", shell.onNativeThemeUpdated);
	registerProviderIpc(createProviderService());
	const engine = startEngineBridge();
	registerEngineIpc(engine);
	app.on("before-quit", () => engine.dispose());

	const theme =
		settings.theme === "system"
			? nativeTheme.shouldUseDarkColors
				? "dark"
				: "light"
			: settings.theme;
	createMainWindow(theme);

	app.on("activate", () => {
		if (BrowserWindow.getAllWindows().length === 0) {
			createMainWindow(theme);
		}
	});
});

app.on("window-all-closed", () => {
	if (process.platform !== "darwin") {
		app.quit();
	}
});
