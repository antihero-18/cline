import { applyCrownDataEnvironment } from "../main/paths";
import type { ModelSelection, PlanDecision, SessionMode } from "../shared/api";
import type {
	EngineToMainMessage,
	MainToEngineMessage,
} from "../shared/engine-protocol";
import { type EngineRequestMethod, engineRequestSchemas } from "../shared/ipc";
import type { ThinkingLevel } from "../shared/providers";
import { type CrownEngine, createCrownEngine } from "./core";
import { redactSecrets } from "./redact";

// Set Crown's folders before the engine modules read them.
applyCrownDataEnvironment();

const port = process.parentPort;
if (!port) {
	throw new Error(
		"The Crown engine must run inside Electron's utility process.",
	);
}

function post(message: EngineToMainMessage): void {
	port.postMessage(message);
}

const engine: CrownEngine = createCrownEngine({
	onEvent: (name, payload) => {
		post({ kind: "event", name, payload });
	},
});

function errorText(error: unknown): string {
	if (error instanceof Error && error.message.trim()) {
		return error.message;
	}
	if (typeof error === "string" && error.trim()) {
		return error;
	}
	return "The engine could not complete the request.";
}

async function dispatch(
	method: EngineRequestMethod,
	args: Record<string, unknown>,
): Promise<unknown> {
	switch (method) {
		case "openProject":
			return await engine.openProject(args.path as string);
		case "listSessions":
			return await engine.listSessions(args.projectPath as string);
		case "readMessages":
			return await engine.readMessages(args.sessionId as string);
		case "startSession":
			return await engine.startSession({
				projectPath: args.projectPath as string,
				...(typeof args.providerId === "string"
					? { providerId: args.providerId }
					: {}),
				...(typeof args.modelId === "string" ? { modelId: args.modelId } : {}),
				...(typeof args.thinkingLevel === "string"
					? { thinkingLevel: args.thinkingLevel as ThinkingLevel }
					: {}),
				...(args.mode === "plan" || args.mode === "act"
					? { mode: args.mode as SessionMode }
					: {}),
			});
		case "send":
			await engine.send(
				args.sessionId as string,
				args.text as string,
				typeof args.providerId === "string" && typeof args.modelId === "string"
					? {
							providerId: args.providerId as ModelSelection["providerId"],
							modelId: args.modelId,
							...(typeof args.thinkingLevel === "string"
								? { thinkingLevel: args.thinkingLevel as ThinkingLevel }
								: {}),
						}
					: undefined,
			);
			return null;
		case "abort":
			await engine.abort(args.sessionId as string);
			return null;
		case "setMode":
			await engine.setMode(args.sessionId as string, args.mode as SessionMode);
			return null;
		case "approve":
			engine.approve(args.sessionId as string, args.requestId as string);
			return null;
		case "reject":
			engine.reject(args.sessionId as string, args.requestId as string);
			return null;
		case "planDecision":
			return await engine.planDecision(
				args.planId as string,
				args.decision as PlanDecision,
				typeof args.comment === "string" ? args.comment : undefined,
			);
		case "answerQuestion":
			engine.answerQuestion(
				args.sessionId as string,
				args.requestId as string,
				args.answer as string,
			);
			return null;
		default:
			throw new Error(`Unsupported engine request: ${method}`);
	}
}

port.on("message", (event: MessageEvent<MainToEngineMessage>) => {
	const message = event.data;
	if (!message || typeof message !== "object") {
		return;
	}
	if (message.kind === "cancelApprovals") {
		engine.cancelPendingApprovals();
		return;
	}
	if (message.kind === "shutdown") {
		void engine
			.dispose()
			.catch(() => undefined)
			.finally(() => process.exit(0));
		return;
	}
	if (message.kind !== "request") {
		return;
	}
	const { id, method } = message;
	const schema = engineRequestSchemas[method];
	if (!schema) {
		post({
			kind: "response",
			id,
			ok: false,
			error: "Unknown engine request.",
		});
		return;
	}
	const parsed = schema.safeParse(message.args);
	if (!parsed.success) {
		post({
			kind: "response",
			id,
			ok: false,
			error: "The request was not valid.",
		});
		return;
	}
	dispatch(method, parsed.data as Record<string, unknown>)
		.then((result) => {
			post({ kind: "response", id, ok: true, result });
		})
		.catch((error: unknown) => {
			const message = errorText(error);
			console.error(
				`[engine] request failed (${method}): ${redactSecrets(message)}`,
			);
			post({
				kind: "response",
				id,
				ok: false,
				error: redactSecrets(message),
			});
		});
});

post({ kind: "ready" });
