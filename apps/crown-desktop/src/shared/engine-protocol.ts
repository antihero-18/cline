import type { EngineEventName, EngineRequestMethod } from "./ipc";

export type EngineRequestMessage = {
	kind: "request";
	id: number;
	method: EngineRequestMethod;
	args: unknown;
};

export type EngineResponseMessage =
	| { kind: "response"; id: number; ok: true; result: unknown }
	| { kind: "response"; id: number; ok: false; error: string };

export type EngineEventMessage = {
	kind: "event";
	name: EngineEventName;
	payload: unknown;
};

export type MainToEngineMessage =
	| EngineRequestMessage
	| { kind: "cancelApprovals" }
	| { kind: "shutdown" };

export type EngineToMainMessage =
	| EngineResponseMessage
	| EngineEventMessage
	| { kind: "ready" };
