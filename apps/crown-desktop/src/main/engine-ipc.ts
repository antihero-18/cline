import { ipcMain } from "electron";
import { ENGINE_REQUEST_CHANNELS } from "../shared/channels";
import { type EngineRequestMethod, engineRequestSchemas } from "../shared/ipc";
import type { EngineBridge } from "./engine-bridge";

// Requests wired so far. The remaining engine channels stay defined for later phases.
const ACTIVE_METHODS: EngineRequestMethod[] = [
	"openProject",
	"listSessions",
	"readMessages",
	"startSession",
	"send",
	"abort",
	"setMode",
	"approve",
	"reject",
	"planDecision",
	"answerQuestion",
];

export function registerEngineIpc(bridge: EngineBridge): void {
	for (const method of ACTIVE_METHODS) {
		const channel = ENGINE_REQUEST_CHANNELS[method];
		ipcMain.handle(channel, async (_event, input: unknown) => {
			const args = engineRequestSchemas[method].parse(input);
			if (method === "planDecision") {
				return await bridge.decidePlan(
					args as {
						planId: string;
						decision: "reject" | "approve" | "approve_auto";
						comment?: string;
					},
				);
			}
			return await bridge.request(method, args);
		});
	}
}
