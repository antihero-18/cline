import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderSettingsManager } from "@cline/core";
import { type CrownEngine, createCrownEngine } from "../src/engine/core";
import { removeTempDir } from "./cleanup";

interface CollectedEvent {
	name: string;
	payload: Record<string, unknown>;
}

function sse(events: Array<{ event: string; data: unknown }>): Response {
	const body = events
		.map(
			({ event, data }) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
		)
		.join("");
	return new Response(body, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

function emptyAnthropicResponse(): Response {
	return sse([
		{
			event: "message_start",
			data: {
				type: "message_start",
				message: {
					id: "msg_empty",
					type: "message",
					role: "assistant",
					model: "claude-sonnet-5-5",
					content: [],
					stop_reason: null,
					stop_sequence: null,
					usage: { input_tokens: 5, output_tokens: 1 },
				},
			},
		},
		{
			event: "message_delta",
			data: {
				type: "message_delta",
				delta: { stop_reason: "end_turn", stop_sequence: null },
				usage: { output_tokens: 1 },
			},
		},
		{ event: "message_stop", data: { type: "message_stop" } },
	]);
}

function googleResponse(parts: unknown[]): Response {
	const body = `data: ${JSON.stringify({
		candidates: [
			{
				content: { parts, role: "model" },
				finishReason: "STOP",
			},
		],
		usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3 },
	})}\n\n`;
	return new Response(body, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

function storeProvider(
	providerId: string,
	apiKey: string,
	extra: Record<string, unknown> = {},
): void {
	const manager = new ProviderSettingsManager();
	manager.saveProviderSettings({
		...(manager.getProviderSettings(providerId) ?? {}),
		provider: providerId,
		apiKey,
		...extra,
	});
}

function collect(events: CollectedEvent[]) {
	return (name: string, payload: unknown) =>
		events.push({ name, payload: payload as Record<string, unknown> });
}

function phases(events: CollectedEvent[]): string[] {
	return events
		.filter((event) => event.name === "turnPhase")
		.map((event) => String(event.payload.phase ?? ""));
}

let tempRoot = "";
let projectDir = "";
const activeEngines: CrownEngine[] = [];

function createTestEngine(
	onEvent: (name: string, payload: unknown) => void,
	fetchImpl?: typeof fetch,
): CrownEngine {
	const engine = createCrownEngine({
		onEvent,
		...(fetchImpl ? { fetchImpl } : {}),
	});
	activeEngines.push(engine);
	return engine;
}

beforeEach(() => {
	tempRoot = mkdtempSync(join(tmpdir(), "crown-model-test-"));
	projectDir = join(tempRoot, "demo-project");
	mkdirSync(projectDir, { recursive: true });
	writeFileSync(join(projectDir, "README.md"), "Demo.\n");
	process.env.CLINE_DIR = join(tempRoot, "crown");
	process.env.CLINE_DATA_DIR = join(tempRoot, "crown", "data");
});

afterEach(async () => {
	for (const engine of activeEngines.splice(0)) {
		await engine.dispose();
	}
	removeTempDir(tempRoot);
	tempRoot = "";
});

describe("Empty model responses", () => {
	test("turns an empty response into a visible error", async () => {
		storeProvider("anthropic", "crown-empty-key-1");
		const events: CollectedEvent[] = [];
		const fetchImpl = (async () =>
			emptyAnthropicResponse()) as unknown as typeof fetch;
		const engine = createTestEngine(collect(events), fetchImpl);
		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
			providerId: "anthropic",
			modelId: "claude-sonnet-5-5",
		});
		await engine.send(sessionId, "Hello");

		const error = events.find((event) => event.name === "error");
		expect(String(error?.payload.message ?? "")).toBe(
			"claude-sonnet-5-5 returned an empty response",
		);
		const finished = events.find((event) => event.name === "turnFinished");
		expect(finished?.payload.stopReason).toBe("error");
		expect(phases(events)).toContain("error");
		expect(events.some((event) => event.name === "textDelta")).toBe(false);
	}, 30_000);

	test("treats a reasoning-only Google reply as an empty response", async () => {
		storeProvider("gemini", "crown-empty-key-2");
		const events: CollectedEvent[] = [];
		const fetchImpl = (async () =>
			googleResponse([
				{ text: "thinking only", thought: true, thoughtSignature: "sig-1" },
			])) as unknown as typeof fetch;
		const engine = createTestEngine(collect(events), fetchImpl);
		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
			providerId: "gemini",
			modelId: "gemini-4-hydrogen",
		});
		await engine.send(sessionId, "Hello");

		const error = events.find((event) => event.name === "error");
		expect(String(error?.payload.message ?? "")).toBe(
			"gemini-4-hydrogen returned an empty response",
		);
		const finished = events.find((event) => event.name === "turnFinished");
		expect(finished?.payload.stopReason).toBe("error");
	}, 30_000);
});

describe("Thinking level provider options", () => {
	test("sends the default low level and a selected high level to Google", async () => {
		storeProvider("gemini", "crown-thinking-key-3");
		const bodies: Array<Record<string, unknown>> = [];
		const events: CollectedEvent[] = [];
		const fetchImpl = (async (
			_input: string | URL | Request,
			init?: RequestInit,
		) => {
			const raw = typeof init?.body === "string" ? init.body : "{}";
			bodies.push(JSON.parse(raw) as Record<string, unknown>);
			return googleResponse([{ text: "Hi!" }]);
		}) as unknown as typeof fetch;
		const engine = createTestEngine(collect(events), fetchImpl);

		const lowSession = await engine.startSession({
			projectPath: projectDir,
			providerId: "gemini",
			modelId: "gemini-4-hydrogen",
		});
		await engine.send(lowSession.sessionId, "Hello");
		expect(bodies.length).toBe(1);
		expect(
			(
				(bodies[0]?.generationConfig as Record<string, unknown> | undefined)
					?.thinkingConfig as Record<string, unknown> | undefined
			)?.thinkingLevel,
		).toBe("low");
		expect(phases(events)).toContain("connecting");
		expect(phases(events)).toContain("writing");
		expect(phases(events)).toContain("done");

		const highSession = await engine.startSession({
			projectPath: projectDir,
			providerId: "gemini",
			modelId: "gemini-4-hydrogen",
			thinkingLevel: "high",
		});
		await engine.send(highSession.sessionId, "Hello");
		expect(bodies.length).toBe(2);
		expect(
			(
				(bodies[1]?.generationConfig as Record<string, unknown> | undefined)
					?.thinkingConfig as Record<string, unknown> | undefined
			)?.thinkingLevel,
		).toBe("high");
	}, 30_000);

	test("does not send a thinking level for models that do not support it", async () => {
		storeProvider("gemini", "crown-thinking-key-4");
		const bodies: Array<Record<string, unknown>> = [];
		const fetchImpl = (async (
			_input: string | URL | Request,
			init?: RequestInit,
		) => {
			const raw = typeof init?.body === "string" ? init.body : "{}";
			bodies.push(JSON.parse(raw) as Record<string, unknown>);
			return googleResponse([{ text: "Hi!" }]);
		}) as unknown as typeof fetch;
		const engine = createTestEngine(collect([]), fetchImpl);
		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
			providerId: "gemini",
			modelId: "gemini-2.5-flash",
			thinkingLevel: "high",
		});
		await engine.send(sessionId, "Hello");
		const generation = bodies[0]?.generationConfig as
			| Record<string, unknown>
			| undefined;
		expect(
			(generation?.thinkingConfig as Record<string, unknown> | undefined)
				?.thinkingLevel,
		).toBeUndefined();
	}, 30_000);
});
