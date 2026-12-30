import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderSettingsManager } from "@cline/core";
import { getProvider } from "@cline/llms";
import {
	type CrownEngine,
	type CrownEngineOptions,
	createCrownEngine,
} from "../src/engine/core";
import { createProviderService } from "../src/main/providers";
import { pickDefaultModelId } from "../src/shared/providers";
import { removeTempDir } from "./cleanup";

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

type MockHandler = (
	req: IncomingMessage,
	res: ServerResponse,
	body: string,
) => void | Promise<void>;

interface MockServer {
	url: string;
	close(): Promise<void>;
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	}
	return Buffer.concat(chunks).toString("utf8");
}

/** Starts a real local HTTP server for a provider mock. */
async function startMockServer(handler: MockHandler): Promise<MockServer> {
	const sockets = new Set<Socket>();
	const server = createServer((req, res) => {
		void readRequestBody(req)
			.then((body) => handler(req, res, body))
			.catch(() => res.destroy());
	});
	server.on("connection", (socket) => {
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") {
		throw new Error("Mock server did not start.");
	}
	return {
		url: `http://127.0.0.1:${address.port}`,
		close: () =>
			new Promise<void>((resolve) => {
				for (const socket of sockets) socket.destroy();
				server.close(() => resolve());
			}),
	};
}

/** Builds an OpenAI-compatible SSE stream, like the NVIDIA endpoint returns. */
function openAiSse(chunks: string[]): string {
	const base = {
		id: "chatcmpl_mock",
		object: "chat.completion.chunk",
		created: 1,
		model: "mock-model",
	};
	const lines = [
		`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] })}\n\n`,
		...chunks.map(
			(content) =>
				`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`,
		),
		`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
		`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 } })}\n\n`,
		"data: [DONE]\n\n",
	];
	return lines.join("");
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

function captureConsoleError(): {
	messages: string[];
	restore: () => void;
} {
	const original = console.error;
	const messages: string[] = [];
	console.error = (...args: unknown[]) => {
		messages.push(
			args
				.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg)))
				.join(" "),
		);
	};
	return { messages, restore: () => (console.error = original) };
}

let tempRoot = "";
let projectDir = "";
let readmePath = "";
const activeEngines: CrownEngine[] = [];

function createTestEngine(options: CrownEngineOptions): CrownEngine {
	const engine = createCrownEngine(options);
	activeEngines.push(engine);
	return engine;
}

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

afterEach(async () => {
	for (const engine of activeEngines.splice(0)) {
		await engine.dispose();
	}
	removeTempDir(tempRoot);
	tempRoot = "";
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
		const engine = createTestEngine({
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
		const restarted = createTestEngine({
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

	test("sends Connor identity in the system prompt, not Cline", async () => {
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
			if (url.includes("/messages")) {
				requestBodies.push(body);
			}
			return textResponse(["Connor here."]);
		};

		const events: CollectedEvent[] = [];
		const engine = createTestEngine({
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
		await engine.send(sessionId, "Who are you?");

		expect(requestBodies.length).toBeGreaterThan(0);
		const combined = requestBodies.join("\n");
		expect(combined).toContain("Connor");
		expect(combined).not.toContain("You are Cline");

		await engine.dispose();
	}, 60_000);

	test("refuses to start without an API key and names the provider", async () => {
		const engine = createTestEngine({ onEvent: () => undefined });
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
		const engine = createTestEngine({ onEvent: () => undefined });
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
			"nvidia",
		]);
		for (const provider of models) {
			expect(provider.models.length).toBeGreaterThan(0);
			expect(
				provider.models.some((m) => m.id === provider.defaultModelId),
			).toBe(true);
		}
	});
});

describe("Engine errors, timeouts, Stop and provider defaults", () => {
	test("shows the provider's real 429 error and logs it without the key", async () => {
		const sampleValue = "crown-four-two-nine-value-0003";
		const requests: Array<{ line: string; key: string }> = [];
		const server = await startMockServer((req, res) => {
			requests.push({
				line: `${req.method} ${req.url}`,
				key: String(req.headers["x-api-key"] ?? ""),
			});
			res.writeHead(429, {
				"content-type": "application/json",
				"retry-after": "0",
			});
			res.end(
				JSON.stringify({
					type: "error",
					error: {
						type: "rate_limit_error",
						message: `Rate limit exceeded for key ${sampleValue}. Try again later.`,
					},
				}),
			);
		});
		const logs = captureConsoleError();
		try {
			storeProvider("anthropic", sampleValue, {
				baseUrl: server.url,
				model: "claude-sonnet-5-5",
			});
			const events: CollectedEvent[] = [];
			const engine = createTestEngine({
				onEvent: (name, payload) =>
					events.push({
						name,
						payload: payload as Record<string, unknown>,
					}),
			});
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
			});
			await engine.send(sessionId, "Hello");

			expect(
				requests.some(
					(request) =>
						request.line.endsWith("/messages") && request.key === sampleValue,
				),
			).toBe(true);
			const errors = events
				.filter((event) => event.name === "error")
				.map((event) => String(event.payload.message ?? ""));
			expect(errors.length).toBe(1);
			expect(errors[0]).toContain("Rate limit exceeded for key");
			expect(errors[0]).toContain("[redacted]");
			expect(errors[0]).not.toContain(sampleValue);

			const finished = events.find((event) => event.name === "turnFinished");
			expect(finished?.payload.stopReason).toBe("error");
			expect(JSON.stringify(events)).not.toContain(sampleValue);

			const logged = logs.messages.join("\n");
			expect(logged).toContain("[engine]");
			expect(logged).toContain("Rate limit exceeded");
			expect(logged).not.toContain(sampleValue);
			await engine.dispose();
		} finally {
			logs.restore();
			await server.close();
		}
	}, 30_000);

	test("shows the provider's unknown model error in the chat", async () => {
		const sampleValue = "crown-unknown-model-value-0008";
		const server = await startMockServer((_req, res) => {
			res.writeHead(404, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					type: "error",
					error: {
						type: "not_found_error",
						message: "model: claude-nope not found",
					},
				}),
			);
		});
		try {
			storeProvider("anthropic", sampleValue, {
				baseUrl: server.url,
				model: "claude-nope",
			});
			const events: CollectedEvent[] = [];
			const engine = createTestEngine({
				onEvent: (name, payload) =>
					events.push({
						name,
						payload: payload as Record<string, unknown>,
					}),
			});
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
				providerId: "anthropic",
				modelId: "claude-nope",
			});
			await engine.send(sessionId, "Hello");
			const error = events.find((event) => event.name === "error");
			expect(String(error?.payload.message ?? "")).toContain(
				"model: claude-nope not found",
			);
			const finished = events.find((event) => event.name === "turnFinished");
			expect(finished?.payload.stopReason).toBe("error");
			expect(JSON.stringify(events)).not.toContain(sampleValue);
			await engine.dispose();
		} finally {
			await server.close();
		}
	}, 30_000);

	test("times out when the model never answers", async () => {
		const sampleValue = "crown-never-answers-value-0004";
		const server = await startMockServer(() => new Promise<void>(() => {}));
		const logs = captureConsoleError();
		try {
			storeProvider("anthropic", sampleValue, {
				baseUrl: server.url,
				model: "claude-sonnet-5-5",
			});
			const events: CollectedEvent[] = [];
			const engine = createTestEngine({
				onEvent: (name, payload) =>
					events.push({
						name,
						payload: payload as Record<string, unknown>,
					}),
				requestTimeoutMs: 500,
			});
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
			});
			const started = Date.now();
			await engine.send(sessionId, "Never answer");
			const elapsed = Date.now() - started;

			expect(elapsed).toBeGreaterThanOrEqual(400);
			expect(elapsed).toBeLessThan(10_000);
			const error = events.find((event) => event.name === "error");
			expect(String(error?.payload.message ?? "")).toContain(
				"did not answer in time",
			);
			const finished = events.find((event) => event.name === "turnFinished");
			expect(finished?.payload.stopReason).toBe("timeout");
			const logged = logs.messages.join("\n");
			expect(logged).toContain("request timeout");
			expect(logged).not.toContain(sampleValue);
			await engine.dispose();
		} finally {
			logs.restore();
			await server.close();
		}
	}, 30_000);

	test("Stop aborts a hanging model call and ends the turn", async () => {
		const sampleValue = "crown-stop-value-0005";
		let markRequestSeen: () => void = () => undefined;
		const requestSeen = new Promise<void>((resolve) => {
			markRequestSeen = resolve;
		});
		const server = await startMockServer(() => {
			markRequestSeen();
			return new Promise<void>(() => {});
		});
		try {
			storeProvider("anthropic", sampleValue, {
				baseUrl: server.url,
				model: "claude-sonnet-5-5",
			});
			const events: CollectedEvent[] = [];
			const engine = createTestEngine({
				onEvent: (name, payload) =>
					events.push({
						name,
						payload: payload as Record<string, unknown>,
					}),
				requestTimeoutMs: 60_000,
			});
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
			});
			const sendPromise = engine.send(sessionId, "Stop me");
			await Promise.race([
				requestSeen,
				new Promise<never>((_, reject) =>
					setTimeout(() => reject(new Error("no request reached mock")), 5000),
				),
			]);
			await engine.abort(sessionId);
			await sendPromise;

			expect(events.filter((event) => event.name === "error")).toEqual([]);
			const finished = events.find((event) => event.name === "turnFinished");
			expect(finished?.payload.stopReason).toBe("aborted");
			await engine.dispose();
		} finally {
			await server.close();
		}
	}, 30_000);

	test("uses NVIDIA when it is the only saved key and lists its catalog models", async () => {
		const sampleValue = "crown-nvidia-value-0006";
		const requests: Array<{ url: string; auth: string; body: string }> = [];
		const server = await startMockServer((req, res, body) => {
			requests.push({
				url: req.url ?? "",
				auth: String(req.headers.authorization ?? ""),
				body,
			});
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.end(openAiSse(["NVIDIA mock ", "answer."]));
		});
		try {
			const service = createProviderService();
			const saved = await service.saveKey("nvidia", sampleValue);
			expect(saved).toEqual({ providerId: "nvidia", hasKey: true });
			storeProvider("nvidia", sampleValue, { baseUrl: server.url });
			expect(JSON.stringify(await service.listKeys())).not.toContain(
				sampleValue,
			);

			const models = await service.listModels();
			const nvidia = models.find((item) => item.providerId === "nvidia");
			const info = await getProvider("nvidia");
			expect(nvidia?.label).toBe("NVIDIA");
			expect(nvidia?.defaultModelId).toBe(info?.defaultModelId);
			expect(
				nvidia?.models.some((model) => model.id === "qwen/qwen4-35b-a3b"),
			).toBe(true);

			const events: CollectedEvent[] = [];
			const engine = createTestEngine({
				onEvent: (name, payload) =>
					events.push({
						name,
						payload: payload as Record<string, unknown>,
					}),
			});
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
			});
			await engine.send(sessionId, "Say hi with NVIDIA");

			expect(requests.length).toBeGreaterThan(0);
			const request = requests[0];
			expect(request?.url).toContain("/chat/completions");
			expect(request?.auth).toBe(`Bearer ${sampleValue}`);
			expect(JSON.parse(request?.body ?? "{}").model).toBe(
				info?.defaultModelId,
			);
			const text = events
				.filter((event) => event.name === "textDelta")
				.map((event) => String(event.payload.text ?? ""))
				.join("");
			expect(text).toContain("NVIDIA mock answer.");
			expect(events.some((event) => event.name === "error")).toBe(false);
			expect(
				events.find((event) => event.name === "turnFinished"),
			).toBeTruthy();
			expect(JSON.stringify(events)).not.toContain(sampleValue);
			await engine.dispose();
		} finally {
			await server.close();
		}
	}, 30_000);

	test("defaults Google to a cheap Flash model", async () => {
		const service = createProviderService();
		const models = await service.listModels();
		const gemini = models.find((item) => item.providerId === "gemini");
		expect(gemini?.defaultModelId).toBe("gemini-3.5-flash-lite");
		expect(gemini?.defaultModelId).not.toBe("gemini-4-neon");
		expect(
			pickDefaultModelId("gemini", "gemini-4-neon", [
				"gemini-4-neon",
				"gemini-x-flash",
			]),
		).toBe("gemini-x-flash");

		const sampleValue = "crown-gemini-value-0007";
		await service.saveKey("gemini", sampleValue);
		const requested: string[] = [];
		const mockFetch = async (
			input: string | URL | Request,
		): Promise<Response> => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			requested.push(url);
			return new Response(
				JSON.stringify({
					error: {
						code: 403,
						message: "API key not valid. Please pass a valid API key.",
						status: "PERMISSION_DENIED",
					},
				}),
				{ status: 403, headers: { "content-type": "application/json" } },
			);
		};
		const events: CollectedEvent[] = [];
		const engine = createTestEngine({
			onEvent: (name, payload) =>
				events.push({
					name,
					payload: payload as Record<string, unknown>,
				}),
			fetchImpl: mockFetch as unknown as typeof fetch,
		});
		try {
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
			});
			await engine.send(sessionId, "Hi");
			expect(requested[0] ?? "").toContain("gemini-3.5-flash-lite");
			const error = events.find((event) => event.name === "error");
			expect(String(error?.payload.message ?? "")).toContain(
				"API key not valid",
			);
			expect(JSON.stringify(events)).not.toContain(sampleValue);
		} finally {
			await engine.dispose();
		}
	}, 30_000);

	test("switches model in the same chat and shows the model used for each turn", async () => {
		const sampleValue = "crown-model-switch-value-0009";
		const modelA = "claude-sonnet-5-5";
		const modelB = "claude-opus-5-5";
		const requests: Array<{ model: string; key: string }> = [];
		const server = await startMockServer(async (req, res, body) => {
			const model = String(JSON.parse(body || "{}").model ?? "");
			requests.push({
				model,
				key: String(req.headers["x-api-key"] ?? ""),
			});
			if (model === modelA) {
				res.writeHead(404, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						type: "error",
						error: {
							type: "not_found_error",
							message: `model: ${modelA} not found`,
						},
					}),
				);
				return;
			}
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.end(await textResponse(["Model B ", "answered."]).text());
		});
		try {
			storeProvider("anthropic", sampleValue, { baseUrl: server.url });
			const events: CollectedEvent[] = [];
			const engine = createTestEngine({
				onEvent: (name, payload) =>
					events.push({
						name,
						payload: payload as Record<string, unknown>,
					}),
			});
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
				providerId: "anthropic",
				modelId: modelA,
			});
			await engine.send(sessionId, "First question");

			const firstStarted = events.find((event) => event.name === "turnStarted");
			expect(firstStarted?.payload.providerId).toBe("anthropic");
			expect(firstStarted?.payload.providerLabel).toBe("Anthropic");
			expect(firstStarted?.payload.modelId).toBe(modelA);
			expect(firstStarted?.payload.modelName).toBe("Claude Sonnet 5.5");
			const firstError = events.find((event) => event.name === "error");
			expect(String(firstError?.payload.message ?? "")).toContain(
				`model: ${modelA} not found`,
			);

			events.length = 0;
			await engine.send(sessionId, "Second question", {
				providerId: "anthropic",
				modelId: modelB,
			});

			expect(requests.map((request) => request.model)).toEqual([
				modelA,
				modelB,
			]);
			expect(requests.every((request) => request.key === sampleValue)).toBe(
				true,
			);
			const secondStarted = events.find(
				(event) => event.name === "turnStarted",
			);
			expect(secondStarted?.payload.modelId).toBe(modelB);
			expect(secondStarted?.payload.modelName).toBe("Claude Opus 5.5");
			expect(events.some((event) => event.name === "error")).toBe(false);
			const answer = events
				.filter((event) => event.name === "textDelta")
				.map((event) => String(event.payload.text ?? ""))
				.join("");
			expect(answer).toContain("Model B answered.");
			const finished = events.find((event) => event.name === "turnFinished");
			expect(finished?.payload.stopReason).toBeUndefined();

			const messages = await engine.readMessages(sessionId);
			expect(
				messages.some(
					(message) =>
						message.role === "assistant" && message.model?.modelId === modelB,
				),
			).toBe(true);
			expect(JSON.stringify(events)).not.toContain(sampleValue);
			await engine.dispose();
		} finally {
			await server.close();
		}
	}, 30_000);

	test("uses the picker model and provider for a saved session after a restart", async () => {
		const anthropicValue = "crown-saved-session-value-0010";
		const nvidiaValue = "crown-saved-nvidia-value-0011";
		const modelA = "claude-sonnet-5-5";
		const nvidiaModel = "qwen/qwen4-35b-a3b";
		const failing = await startMockServer((_req, res) => {
			res.writeHead(404, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					type: "error",
					error: {
						type: "not_found_error",
						message: `model: ${modelA} not found`,
					},
				}),
			);
		});
		const nvidiaRequests: Array<{ model: string; auth: string }> = [];
		const nvidiaServer = await startMockServer(async (req, res, body) => {
			nvidiaRequests.push({
				model: String(JSON.parse(body || "{}").model ?? ""),
				auth: String(req.headers.authorization ?? ""),
			});
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.end(openAiSse(["Switched provider ", "answer."]));
		});
		try {
			storeProvider("anthropic", anthropicValue, { baseUrl: failing.url });
			storeProvider("nvidia", nvidiaValue, { baseUrl: nvidiaServer.url });

			const firstEvents: CollectedEvent[] = [];
			const first = createTestEngine({
				onEvent: (name, payload) =>
					firstEvents.push({
						name,
						payload: payload as Record<string, unknown>,
					}),
			});
			const { sessionId } = await first.startSession({
				projectPath: projectDir,
				providerId: "anthropic",
				modelId: modelA,
			});
			await first.send(sessionId, "First question");
			expect(firstEvents.some((event) => event.name === "error")).toBe(true);
			await first.dispose();

			// A new engine sees only the saved session, like after an app restart.
			const restartedEvents: CollectedEvent[] = [];
			const restarted = createTestEngine({
				onEvent: (name, payload) =>
					restartedEvents.push({
						name,
						payload: payload as Record<string, unknown>,
					}),
			});
			const opened = await restarted.openProject(projectDir);
			expect(opened.sessions.map((session) => session.sessionId)).toContain(
				sessionId,
			);
			await restarted.send(sessionId, "Second question", {
				providerId: "nvidia",
				modelId: nvidiaModel,
			});

			expect(nvidiaRequests.length).toBe(1);
			expect(nvidiaRequests[0]?.model).toBe(nvidiaModel);
			expect(nvidiaRequests[0]?.auth).toBe(`Bearer ${nvidiaValue}`);
			const started = restartedEvents.find(
				(event) => event.name === "turnStarted",
			);
			expect(started?.payload.providerId).toBe("nvidia");
			expect(started?.payload.providerLabel).toBe("NVIDIA");
			expect(started?.payload.modelId).toBe(nvidiaModel);
			expect(started?.payload.modelName).toBe("Qwen4 35B-A3B");
			const answer = restartedEvents
				.filter((event) => event.name === "textDelta")
				.map((event) => String(event.payload.text ?? ""))
				.join("");
			expect(answer).toContain("Switched provider answer.");
			expect(restartedEvents.some((event) => event.name === "error")).toBe(
				false,
			);

			const history = await restarted.readMessages(sessionId);
			expect(
				history.some(
					(message) =>
						message.role === "user" && message.text === "Second question",
				),
			).toBe(true);
			expect(
				history.some(
					(message) =>
						message.role === "assistant" &&
						message.model?.modelId === nvidiaModel,
				),
			).toBe(true);
			const eventsText = JSON.stringify(restartedEvents);
			expect(eventsText).not.toContain(nvidiaValue);
			expect(eventsText).not.toContain(anthropicValue);
			await restarted.dispose();
		} finally {
			await failing.close();
			await nvidiaServer.close();
		}
	}, 60_000);
});
