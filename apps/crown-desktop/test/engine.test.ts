import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCrownEngine } from "../src/engine/core";
import { createProviderService } from "../src/main/providers";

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

function messageStart(): { event: string; data: unknown } {
	return {
		event: "message_start",
		data: {
			type: "message_start",
			message: {
				id: "msg_test",
				type: "message",
				role: "assistant",
				model: "claude-sonnet-5-5",
				content: [],
				stop_reason: null,
				stop_sequence: null,
				usage: { input_tokens: 10, output_tokens: 1 },
			},
		},
	};
}

function textResponse(chunks: string[]): Response {
	const events: Array<{ event: string; data: unknown }> = [
		messageStart(),
		{
			event: "content_block_start",
			data: {
				type: "content_block_start",
				index: 0,
				content_block: { type: "text", text: "" },
			},
		},
	];
	chunks.forEach((text) => {
		events.push({
			event: "content_block_delta",
			data: {
				type: "content_block_delta",
				index: 0,
				delta: { type: "text_delta", text },
			},
		});
	});
	events.push(
		{
			event: "content_block_stop",
			data: { type: "content_block_stop", index: 0 },
		},
		{
			event: "message_delta",
			data: {
				type: "message_delta",
				delta: { stop_reason: "end_turn", stop_sequence: null },
				usage: { output_tokens: 5 },
			},
		},
		{ event: "message_stop", data: { type: "message_stop" } },
	);
	return sse(events);
}

function toolUseResponse(
	toolName: string,
	input: unknown,
	callId: string,
): Response {
	return sse([
		messageStart(),
		{
			event: "content_block_start",
			data: {
				type: "content_block_start",
				index: 0,
				content_block: {
					type: "tool_use",
					id: callId,
					name: toolName,
					input: {},
				},
			},
		},
		{
			event: "content_block_delta",
			data: {
				type: "content_block_delta",
				index: 0,
				delta: {
					type: "input_json_delta",
					partial_json: JSON.stringify(input),
				},
			},
		},
		{
			event: "content_block_stop",
			data: { type: "content_block_stop", index: 0 },
		},
		{
			event: "message_delta",
			data: {
				type: "message_delta",
				delta: { stop_reason: "tool_use", stop_sequence: null },
				usage: { output_tokens: 10 },
			},
		},
		{ event: "message_stop", data: { type: "message_stop" } },
	]);
}

interface CollectedEvent {
	name: string;
	payload: Record<string, unknown>;
}

let tempRoot = "";
let projectDir = "";
let readmePath = "";

function setupFolders(): void {
	tempRoot = mkdtempSync(join(tmpdir(), "crown-engine-test-"));
	projectDir = join(tempRoot, "demo-project");
	mkdirSync(projectDir, { recursive: true });
	readmePath = join(projectDir, "README.md");
	writeFileSync(readmePath, "Crown demo project.\n");
	process.env.CLINE_DIR = join(tempRoot, "crown");
	process.env.CLINE_DATA_DIR = join(tempRoot, "crown", "data");
}

beforeEach(() => {
	setupFolders();
});

afterEach(() => {
	if (tempRoot) {
		rmSync(tempRoot, { recursive: true, force: true });
	}
});

describe("Crown engine", () => {
	test("answers with a mock model, shows the file read, and keeps history after restart", async () => {
		const apiKey = "test-key-sk-123456";
		await createProviderService().saveKey("anthropic", apiKey);

		const requestBodies: string[] = [];
		const mockFetch = async (
			input: string | URL | Request,
			init?: RequestInit,
		): Promise<Response> => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			const body = typeof init?.body === "string" ? init.body : "";
			if (!url.includes("/messages")) {
				return new Response("Not found", { status: 404 });
			}
			requestBodies.push(body);
			if (body.includes('"tool_result"')) {
				return textResponse([
					"This project is a Crown demo. ",
					"I read README.md, which says: Crown demo project.",
				]);
			}
			return toolUseResponse(
				"read_files",
				{ files: [{ path: readmePath }] },
				"toolu_read_1",
			);
		};

		const events: CollectedEvent[] = [];
		const engine = createCrownEngine({
			onEvent: (name, payload) =>
				events.push({
					name,
					payload: payload as Record<string, unknown>,
				}),
			fetchImpl: mockFetch as unknown as typeof fetch,
		});

		const opened = await engine.openProject(projectDir);
		expect(opened.sessions).toEqual([]);

		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
		});
		await engine.send(sessionId, "What does this project do?");

		const text = events
			.filter((event) => event.name === "textDelta")
			.map((event) => String(event.payload.text ?? ""))
			.join("");
		expect(text).toContain("Crown demo project.");
		expect(requestBodies.length).toBe(2);

		const started = events.find((event) => event.name === "toolStarted");
		expect(started?.payload.toolName).toBe("read_files");
		const finished = events.find((event) => event.name === "toolFinished");
		expect(finished?.payload.isError).toBe(false);
		expect(events.some((event) => event.name === "turnFinished")).toBe(true);
		expect(JSON.stringify(events)).not.toContain(apiKey);

		const sessions = await engine.listSessions(projectDir);
		expect(sessions.length).toBe(1);
		expect(sessions[0]?.sessionId).toBe(sessionId);
		expect(sessions[0]?.title).toBe("What does this project do?");

		const messages = await engine.readMessages(sessionId);
		expect(messages[0]?.role).toBe("user");
		expect(messages[0]?.text).toBe("What does this project do?");
		const assistantText = messages
			.filter((message) => message.role === "assistant")
			.map((message) => message.text)
			.join(" ");
		expect(assistantText).toContain("Crown demo project.");
		const tools = messages.flatMap((message) => message.tools ?? []);
		expect(tools[0]?.toolName).toBe("read_files");
		expect(tools[0]?.status).toBe("done");

		await engine.dispose();

		// A fresh engine reads the same folder and history from disk.
		const restarted = createCrownEngine({
			onEvent: () => undefined,
			fetchImpl: mockFetch as unknown as typeof fetch,
		});
		const reopened = await restarted.openProject(projectDir);
		expect(reopened.sessions.map((session) => session.sessionId)).toEqual([
			sessionId,
		]);
		const history = await restarted.readMessages(sessionId);
		expect(
			history
				.filter((message) => message.role === "assistant")
				.map((message) => message.text)
				.join(" "),
		).toContain("Crown demo project.");
		await restarted.dispose();
	}, 60_000);

	test("refuses to start without an API key and names the provider", async () => {
		const engine = createCrownEngine({ onEvent: () => undefined });
		await expect(
			engine.startSession({
				projectPath: projectDir,
				providerId: "openai-native",
			}),
		).rejects.toThrow("Add an OpenAI API key in Settings to start.");
		await expect(
			engine.startSession({ projectPath: projectDir }),
		).rejects.toThrow("Add an API key in Settings to start.");
		await engine.dispose();
	});

	test("reports a missing folder clearly", async () => {
		const engine = createCrownEngine({ onEvent: () => undefined });
		await expect(engine.openProject(join(projectDir, "gone"))).rejects.toThrow(
			"That folder no longer exists",
		);
		await engine.dispose();
	});
});

describe("Provider API keys", () => {
	test("stores keys masked, owner-only, and removes them", async () => {
		const service = createProviderService();
		const sampleValue = "crown-test-value-0001";
		const saved = await service.saveKey("anthropic", sampleValue);
		expect(saved).toEqual({ providerId: "anthropic", hasKey: true });

		const keys = await service.listKeys();
		expect(JSON.stringify(keys)).not.toContain(sampleValue);
		expect(keys.find((key) => key.providerId === "anthropic")?.hasKey).toBe(
			true,
		);
		expect(keys.find((key) => key.providerId === "gemini")?.hasKey).toBe(false);

		const settingsPath = join(
			process.env.CLINE_DATA_DIR ?? "",
			"settings",
			"providers.json",
		);
		const fileText = readFileSync(settingsPath, "utf8");
		expect(fileText).toContain(sampleValue);
		if (process.platform !== "win32") {
			expect(statSync(settingsPath).mode & 0o777).toBe(0o600);
		}

		const removed = await service.removeKey("anthropic");
		expect(removed).toEqual({ providerId: "anthropic", hasKey: false });
		expect(readFileSync(settingsPath, "utf8")).not.toContain(sampleValue);
	});

	test("lists chat models from @cline/llms", async () => {
		const service = createProviderService();
		const models = await service.listModels();
		expect(models.map((item) => item.providerId)).toEqual([
			"anthropic",
			"openai-native",
			"gemini",
		]);
		for (const provider of models) {
			expect(provider.models.length).toBeGreaterThan(0);
			expect(
				provider.models.some((m) => m.id === provider.defaultModelId),
			).toBe(true);
		}
	});
});
