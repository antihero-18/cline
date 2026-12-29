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
	const window = createMainWindow(theme);
	// Closing the window or losing the renderer rejects any waiting approval.
	window.on("closed", () => engine.cancelPendingApprovals());
	window.webContents.on("render-process-gone", () =>
		engine.cancelPendingApprovals(),
	);
	window.webContents.on("destroyed", () => engine.cancelPendingApprovals());

	app.on("activate", () => {
		if (BrowserWindow.getAllWindows().length === 0) {
			const next = createMainWindow(theme);
			next.on("closed", () => engine.cancelPendingApprovals());
			next.webContents.on("render-process-gone", () =>
				engine.cancelPendingApprovals(),
			);
			next.webContents.on("destroyed", () => engine.cancelPendingApprovals());
		}
	});
});

app.on("window-all-closed", () => {
	if (process.platform !== "darwin") {
		app.quit();
	}
});
