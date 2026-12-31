import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, utilityProcess } from "electron";
import type { PlanDecision, PlanDecisionResult } from "../shared/api";
import { ENGINE_EVENT_CHANNELS } from "../shared/channels";
import type {
	EngineEventMessage,
	EngineToMainMessage,
	MainToEngineMessage,
} from "../shared/engine-protocol";
import {
	type EngineEventName,
	type EngineRequestMethod,
	engineEventSchemas,
} from "../shared/ipc";

const MAIN_DIR = fileURLToPath(new URL(".", import.meta.url));
const READY_TIMEOUT_MS = 20_000;

interface PendingRequest {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
}

export interface PlanDecisionInput {
	planId: string;
	decision: PlanDecision;
	comment?: string;
}

export interface EngineBridge {
	request(method: EngineRequestMethod, args: unknown): Promise<unknown>;
	/** Ignores a decision unless it matches the plan waiting for review. */
	decidePlan(input: PlanDecisionInput): Promise<PlanDecisionResult>;
	/** Reject every waiting approval when the window closes or its renderer is gone. */
	cancelPendingApprovals(): void;
	dispose(): void;
}

function broadcastEvent(name: EngineEventName, payload: unknown): void {
	if (!(name in engineEventSchemas)) {
		return;
	}
	const parsed = engineEventSchemas[name].safeParse(payload);
	if (!parsed.success) {
		return;
	}
	for (const window of BrowserWindow.getAllWindows()) {
		if (!window.isDestroyed()) {
			window.webContents.send(ENGINE_EVENT_CHANNELS[name], parsed.data);
		}
	}
}

/**
 * Runs the @cline/core engine in an Electron utility process. Long agent turns
 * never block the UI. Requests are validated before they cross the boundary and
 * events are validated again before they reach the renderer.
 */
export function startEngineBridge(): EngineBridge {
	const child = utilityProcess.fork(join(MAIN_DIR, "engine.js"), [], {
		serviceName: "Crown Engine",
		stdio: "pipe",
		env: { ...process.env },
	});
	let disposed = false;
	const pending = new Map<number, PendingRequest>();
	// Plan waiting for review, keyed by session. Main ignores stale decisions.
	const waitingPlans = new Map<string, string>();
	let nextId = 1;
	let resolveReady: () => void = () => undefined;
	let rejectReady: (error: Error) => void = () => undefined;
	const readyPromise = new Promise<void>((resolve, reject) => {
		resolveReady = resolve;
		rejectReady = reject;
	});
	// Prevent an unhandled rejection when no request ever waits on startup.
	void readyPromise.catch(() => undefined);

	child.stdout?.on("data", (chunk: Buffer) => {
		const line = chunk.toString().trim();
		if (line) {
			console.log(`[engine] ${line}`);
		}
	});
	child.stderr?.on("data", (chunk: Buffer) => {
		const line = chunk.toString().trim();
		if (line) {
			console.error(`[engine] ${line}`);
		}
	});

	const failAll = (message: string) => {
		for (const entry of pending.values()) {
			entry.reject(new Error(message));
		}
		pending.clear();
	};

	const handleMessage = (message: EngineToMainMessage) => {
		if (!message || typeof message !== "object") {
			return;
		}
		if (message.kind === "ready") {
			resolveReady();
			return;
		}
		if (message.kind === "response") {
			const entry = pending.get(message.id);
			if (!entry) {
				return;
			}
			pending.delete(message.id);
			if (message.ok) {
				entry.resolve(message.result);
			} else {
				entry.reject(new Error(message.error));
			}
			return;
		}
		if (message.kind === "event") {
			const event = message as EngineEventMessage;
			if (event.name === "planProposed") {
				const parsed = engineEventSchemas.planProposed.safeParse(event.payload);
				if (parsed.success) {
					waitingPlans.set(parsed.data.sessionId, parsed.data.planId);
				}
			}
			if (event.name === "turnStarted") {
				const payload = event.payload as { sessionId?: unknown } | null;
				if (typeof payload?.sessionId === "string") {
					waitingPlans.delete(payload.sessionId);
				}
			}
			broadcastEvent(event.name, event.payload);
		}
	};

	child.on("message", (message: EngineToMainMessage) => handleMessage(message));

	child.on("exit", () => {
		const message = "The engine stopped. Restart Crown.";
		if (!disposed) {
			rejectReady(new Error(message));
			failAll(message);
			broadcastEvent("error", { message });
		}
	});

	const post = (message: MainToEngineMessage) => {
		if (disposed) {
			throw new Error("The engine is not running.");
		}
		child.postMessage(message);
	};

	const request: EngineBridge["request"] = async (method, args) => {
		if (method === "abort") {
			const payload = args as { sessionId?: unknown } | null;
			if (typeof payload?.sessionId === "string") {
				waitingPlans.delete(payload.sessionId);
			}
		}
		await Promise.race([
			readyPromise,
			new Promise<never>((_, reject) =>
				setTimeout(
					() => reject(new Error("The engine took too long to start.")),
					READY_TIMEOUT_MS,
				),
			),
		]);
		const id = nextId++;
		return await new Promise<unknown>((resolve, reject) => {
			pending.set(id, { resolve, reject });
			try {
				post({ kind: "request", id, method, args });
			} catch (error) {
				pending.delete(id);
				reject(error instanceof Error ? error : new Error(String(error)));
				return;
			}
		});
	};

	return {
		request,

		async decidePlan(input) {
			const sessionId = [...waitingPlans.entries()].find(
				([, planId]) => planId === input.planId,
			)?.[0];
			if (!sessionId) {
				return { accepted: false };
			}
			// Claim the plan before awaiting, so a double click is ignored.
			waitingPlans.delete(sessionId);
			const result = (await request(
				"planDecision",
				input,
			)) as PlanDecisionResult;
			return result;
		},

		cancelPendingApprovals() {
			waitingPlans.clear();
			if (disposed) {
				return;
			}
			try {
				child.postMessage({ kind: "cancelApprovals" });
			} catch {
				// The process may already be gone; pending approvals are then rejected anyway.
			}
		},

		dispose() {
			if (disposed) {
				return;
			}
			disposed = true;
			waitingPlans.clear();
			failAll("Crown is closing.");
			try {
				child.postMessage({ kind: "shutdown" });
			} catch {
				// The process may already be gone.
			}
			setTimeout(() => child.kill(), 1500).unref();
		},
	};
}
