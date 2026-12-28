import { ipcMain } from "electron";
import { ENGINE_REQUEST_CHANNELS } from "../shared/channels";
import { type EngineRequestMethod, engineRequestSchemas } from "../shared/ipc";
import type { EngineBridge } from "./engine-bridge";

// Requests wired in Phase 2. The remaining engine channels stay defined for later phases.
const ACTIVE_METHODS: EngineRequestMethod[] = [
	"openProject",
	"listSessions",
	"readMessages",
	"startSession",
	"send",
	"abort",
];

export function registerEngineIpc(bridge: EngineBridge): void {
	for (const method of ACTIVE_METHODS) {
		const channel = ENGINE_REQUEST_CHANNELS[method];
		ipcMain.handle(channel, async (_event, input: unknown) => {
			const args = engineRequestSchemas[method].parse(input);
			return await bridge.request(method, args);
		});
	}
}
