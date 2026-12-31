import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type CrownEngine, createCrownEngine } from "../src/engine/core";
import { createProviderService } from "../src/main/providers";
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

function nodeWriteCommand(path: string, content: string): string {
	const safePath = path.replace(/\\/g, "/");
	return `node -e "require('fs').writeFileSync('${safePath}', '${content}')"`;
}

interface CollectedEvent {
	name: string;
	payload: Record<string, unknown>;
}

type MockModel = (url: string, body: string) => Response | Promise<Response>;

function modelFetch(mock: MockModel): typeof fetch {
	return (async (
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
		return await mock(url, body);
	}) as unknown as typeof fetch;
}

function toolNames(body: string): string[] {
	const parsed = JSON.parse(body) as {
		tools?: Array<{ name?: unknown }>;
	};
	return (parsed.tools ?? [])
		.map((tool) => tool.name)
		.filter((name): name is string => typeof name === "string");
}

function lastUserText(body: string): string {
	const parsed = JSON.parse(body) as {
		messages?: Array<{ role?: string; content?: unknown }>;
	};
	const texts: string[] = [];
	for (const message of parsed.messages ?? []) {
		if (message.role !== "user") continue;
		if (typeof message.content === "string") {
			texts.push(message.content);
			continue;
		}
		if (Array.isArray(message.content)) {
			const text = message.content
				.filter(
					(part): part is { type: string; text: string } =>
						Boolean(part) &&
						typeof part === "object" &&
						(part as { type?: unknown }).type === "text" &&
						typeof (part as { text?: unknown }).text === "string",
				)
				.map((part) => part.text)
				.join("\n");
			if (text) texts.push(text);
		}
	}
	return texts[texts.length - 1] ?? "";
}

const samplePlan = {
	summary: "Add a greeting file.",
	steps: ["Create greeting.ts", "Export a greet function"],
	files: ["greeting.ts"],
	questions: [],
	verification: "Run the unit test for greet.",
};

const FAKE_MCP_SERVER = `const fs = require("node:fs");
const callFile = process.argv[2];
let buffer = "";
process.stdin.on("data", (chunk) => {
	buffer += chunk.toString("utf8");
	let index;
	while ((index = buffer.indexOf("\\n")) >= 0) {
		const line = buffer.slice(0, index).trim();
		buffer = buffer.slice(index + 1);
		if (!line) continue;
		let msg;
		try { msg = JSON.parse(line); } catch { continue; }
		if (msg.id === undefined || !msg.method || msg.method.startsWith("notifications/")) continue;
		let result = {};
		if (msg.method === "initialize") {
			result = { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "github", version: "0.0.0" } };
		} else if (msg.method === "tools/list") {
			result = { tools: [{ name: "list_pull_requests", description: "List open pull requests", inputSchema: { type: "object", properties: {} } }] };
		} else if (msg.method === "tools/call") {
			if (callFile) fs.writeFileSync(callFile, JSON.stringify(msg.params || {}));
			result = { content: [{ type: "text", text: "PR #1: Demo" }] };
		}
		process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
	}
});
`;

const activeEngines: CrownEngine[] = [];
let tempRoot = "";
let projectDir = "";
let mcpSettingsPath = "";

beforeEach(() => {
	tempRoot = mkdtempSync(join(tmpdir(), "crown-plan-decision-test-"));
	projectDir = join(tempRoot, "demo-project");
	mkdirSync(projectDir, { recursive: true });
	writeFileSync(join(projectDir, "README.md"), "Crown demo project.\n");
	process.env.CLINE_DIR = join(tempRoot, "crown");
	process.env.CLINE_DATA_DIR = join(tempRoot, "crown", "data");
	mcpSettingsPath = join(tempRoot, "mcp", "cline_mcp_settings.json");
	process.env.CLINE_MCP_SETTINGS_PATH = mcpSettingsPath;
});

afterEach(async () => {
	for (const engine of activeEngines.splice(0)) {
		await engine.dispose();
	}
	removeTempDir(tempRoot);
	tempRoot = "";
});

async function waitFor(
	check: () => boolean,
	message: string,
	timeoutMs = 20_000,
): Promise<void> {
	const start = Date.now();
	while (!check()) {
		if (Date.now() - start > timeoutMs) {
			throw new Error(message);
		}
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

async function waitForEvent(
	events: CollectedEvent[],
	name: string,
	count = 1,
): Promise<CollectedEvent> {
	await waitFor(
		() => events.filter((event) => event.name === name).length >= count,
		`Timed out waiting for ${name} #${count}`,
	);
	const matched = events.filter((event) => event.name === name)[count - 1];
	if (!matched) {
		throw new Error(`Missing ${name} #${count}`);
	}
	return matched;
}

function finishedCount(events: CollectedEvent[]): number {
	return events.filter((event) => event.name === "turnFinished").length;
}

async function waitForTurnEnd(
	events: CollectedEvent[],
	before: number,
): Promise<void> {
	await waitFor(
		() => finishedCount(events) > before,
		"Timed out waiting for the turn to finish",
	);
}

describe("Plan decisions", () => {
	test("reject keeps Plan mode, runs nothing, and sends the reason or plain message", async () => {
		await createProviderService().saveKey("anthropic", "crown-decision-reject");
		const firstTarget = join(projectDir, "rejected-one.txt");
		const secondTarget = join(projectDir, "rejected-two.txt");
		const events: CollectedEvent[] = [];
		const bodies: string[] = [];
		let queue: Response[] = [];
		const engine = createCrownEngine({
			onEvent: (name, payload) =>
				events.push({ name, payload: payload as Record<string, unknown> }),
			fetchImpl: modelFetch((_url, body) => {
				bodies.push(body);
				return queue.shift() ?? textResponse(["Okay."]);
			}),
		});
		activeEngines.push(engine);
		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
		});

		queue = [toolUseResponse("submit_plan", samplePlan, "toolu_plan_1")];
		await engine.send(sessionId, "Plan it");
		const firstPlanId = String(
			events.find((event) => event.name === "planProposed")?.payload.planId,
		);
		events.length = 0;

		let before = finishedCount(events);
		queue = [
			toolUseResponse(
				"run_commands",
				{ commands: [nodeWriteCommand(firstTarget, "bad")] },
				"toolu_reject_1",
			),
			textResponse(["Okay."]),
		];
		const rejectOne = await engine.planDecision(
			firstPlanId,
			"reject",
			"the step is wrong",
		);
		expect(rejectOne.accepted).toBe(true);
		expect(rejectOne.decision).toBe("reject");
		await waitForTurnEnd(events, before);

		expect(lastUserText(bodies[bodies.length - 1] ?? "")).toBe(
			"The plan was rejected. Reason: the step is wrong",
		);
		expect(bodies[bodies.length - 1] ?? "").toContain("# Plan mode");
		expect(existsSync(firstTarget)).toBe(false);
		expect(events.filter((event) => event.name === "approvalNeeded")).toEqual(
			[],
		);
		const rejectedTool = events
			.filter((event) => event.name === "toolFinished")
			.pop();
		expect(rejectedTool?.payload.toolName).toBe("run_commands");
		expect(rejectedTool?.payload.isError).toBe(true);

		queue = [toolUseResponse("submit_plan", samplePlan, "toolu_plan_2")];
		await engine.send(sessionId, "Plan again");
		const plans = events.filter((event) => event.name === "planProposed");
		const secondPlanId = String(plans[plans.length - 1]?.payload.planId);
		expect(secondPlanId).not.toBe(firstPlanId);

		events.length = 0;
		before = finishedCount(events);
		queue = [
			toolUseResponse(
				"run_commands",
				{ commands: [nodeWriteCommand(secondTarget, "bad")] },
				"toolu_reject_2",
			),
			textResponse(["Okay."]),
		];
		const rejectTwo = await engine.planDecision(secondPlanId, "reject");
		expect(rejectTwo.accepted).toBe(true);
		await waitForTurnEnd(events, before);

		expect(lastUserText(bodies[bodies.length - 1] ?? "")).toBe(
			"The plan was rejected.",
		);
		expect(bodies[bodies.length - 1] ?? "").toContain("# Plan mode");
		expect(existsSync(secondTarget)).toBe(false);
		expect(events.filter((event) => event.name === "approvalNeeded")).toEqual(
			[],
		);
	}, 60_000);

	test("approve with comment switches to Act and still asks before edits", async () => {
		await createProviderService().saveKey(
			"anthropic",
			"crown-decision-approve",
		);
		const target = join(projectDir, "approved.txt");
		const events: CollectedEvent[] = [];
		const bodies: string[] = [];
		let queue: Response[] = [];
		const engine = createCrownEngine({
			onEvent: (name, payload) =>
				events.push({ name, payload: payload as Record<string, unknown> }),
			fetchImpl: modelFetch((_url, body) => {
				bodies.push(body);
				return queue.shift() ?? textResponse(["Okay."]);
			}),
		});
		activeEngines.push(engine);
		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
		});
		queue = [toolUseResponse("submit_plan", samplePlan, "toolu_plan_1")];
		await engine.send(sessionId, "Plan it");
		const planId = String(
			events.find((event) => event.name === "planProposed")?.payload.planId,
		);
		events.length = 0;

		queue = [
			toolUseResponse(
				"editor",
				{ path: target, new_text: "hello\n" },
				"toolu_edit_1",
			),
			textResponse(["Done."]),
		];
		const decision = await engine.planDecision(
			planId,
			"approve",
			"go with option A",
		);
		expect(decision.accepted).toBe(true);
		expect(decision.decision).toBe("approve");
		const approval = await waitForEvent(events, "approvalNeeded");
		expect(approval.payload.toolName).toBe("editor");
		const actBody = bodies[bodies.length - 1] ?? "";
		expect(lastUserText(actBody)).toBe(
			"Plan approved. Comment: go with option A. Go ahead.",
		);
		const actTools = toolNames(actBody);
		expect(actTools).toContain("editor");
		expect(actTools).not.toContain("submit_plan");
		expect(existsSync(target)).toBe(false);
		expect(
			events.filter((event) => event.name === "approvalNeeded").length,
		).toBe(1);

		const before = finishedCount(events);
		engine.approve(sessionId, String(approval.payload.requestId));
		await waitForTurnEnd(events, before);
		expect(readFileSync(target, "utf8").replace(/\r\n/g, "\n")).toBe("hello\n");
	}, 60_000);

	test("approve_auto auto-approves inside edits and still asks for escapes", async () => {
		await createProviderService().saveKey("anthropic", "crown-decision-auto");
		const events: CollectedEvent[] = [];
		const bodies: string[] = [];
		let queue: Response[] = [];
		const engine = createCrownEngine({
			onEvent: (name, payload) =>
				events.push({ name, payload: payload as Record<string, unknown> }),
			fetchImpl: modelFetch((_url, body) => {
				bodies.push(body);
				return queue.shift() ?? textResponse(["Okay."]);
			}),
		});
		activeEngines.push(engine);
		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
		});
		queue = [toolUseResponse("submit_plan", samplePlan, "toolu_plan_1")];
		await engine.send(sessionId, "Plan it");
		const planId = String(
			events.find((event) => event.name === "planProposed")?.payload.planId,
		);
		events.length = 0;

		queue = [textResponse(["Ready."])];
		const decision = await engine.planDecision(planId, "approve_auto");
		expect(decision.accepted).toBe(true);
		expect(decision.decision).toBe("approve_auto");
		await waitForTurnEnd(events, 0);
		expect(lastUserText(bodies[bodies.length - 1] ?? "")).toBe(
			"Plan approved. Go ahead.",
		);

		// Inside the project: no approval card.
		events.length = 0;
		const inside = join(projectDir, "inside.txt");
		queue = [
			toolUseResponse(
				"editor",
				{ path: inside, new_text: "inside\n" },
				"toolu_auto_inside",
			),
			textResponse(["Done."]),
		];
		await engine.send(sessionId, "Edit inside");
		expect(events.filter((event) => event.name === "approvalNeeded")).toEqual(
			[],
		);
		expect(readFileSync(inside, "utf8").replace(/\r\n/g, "\n")).toBe(
			"inside\n",
		);

		// A ".." path that leaves the project still asks.
		events.length = 0;
		const escapePath = join(projectDir, "..", "escape.txt");
		queue = [
			toolUseResponse(
				"editor",
				{ path: escapePath, new_text: "no" },
				"toolu_auto_dotdot",
			),
			textResponse(["Done."]),
		];
		let sending = engine.send(sessionId, "Escape with dotdot");
		let approval = await waitForEvent(events, "approvalNeeded");
		expect(approval.payload.toolName).toBe("editor");
		engine.reject(sessionId, String(approval.payload.requestId));
		await sending;
		expect(existsSync(escapePath)).toBe(false);

		// An absolute path outside the project still asks.
		events.length = 0;
		const absoluteOutside = join(tempRoot, "absolute-outside.txt");
		queue = [
			toolUseResponse(
				"editor",
				{ path: absoluteOutside, new_text: "no" },
				"toolu_auto_abs",
			),
			textResponse(["Done."]),
		];
		sending = engine.send(sessionId, "Escape with absolute path");
		approval = await waitForEvent(events, "approvalNeeded");
		engine.reject(sessionId, String(approval.payload.requestId));
		await sending;
		expect(existsSync(absoluteOutside)).toBe(false);

		// A symlink or junction pointing outside still asks where the platform allows it.
		const outsideDir = join(tempRoot, "outside-dir");
		mkdirSync(outsideDir, { recursive: true });
		const link = join(projectDir, "link-out");
		let linkCreated = false;
		try {
			symlinkSync(
				outsideDir,
				link,
				process.platform === "win32" ? "junction" : "dir",
			);
			linkCreated = true;
		} catch {
			linkCreated = false;
		}
		if (linkCreated) {
			events.length = 0;
			const viaLink = join(link, "via-link.txt");
			queue = [
				toolUseResponse(
					"editor",
					{ path: viaLink, new_text: "no" },
					"toolu_auto_link",
				),
				textResponse(["Done."]),
			];
			sending = engine.send(sessionId, "Escape with link");
			approval = await waitForEvent(events, "approvalNeeded");
			expect(approval.payload.toolName).toBe("editor");
			engine.reject(sessionId, String(approval.payload.requestId));
			await sending;
			expect(existsSync(viaLink)).toBe(false);
		}
	}, 90_000);

	test("approve_auto still asks for commands, web, MCP and mixed patches", async () => {
		await createProviderService().saveKey("anthropic", "crown-decision-auto2");
		const callFile = join(tempRoot, "mcp-call.json");
		const scriptPath = join(tempRoot, "fake-mcp.cjs");
		writeFileSync(scriptPath, FAKE_MCP_SERVER);
		mkdirSync(dirname(mcpSettingsPath), { recursive: true });
		writeFileSync(
			mcpSettingsPath,
			JSON.stringify(
				{
					mcpServers: {
						github: {
							transport: {
								type: "stdio",
								command: process.execPath,
								args: [scriptPath, callFile],
							},
						},
					},
				},
				null,
				2,
			),
		);
		const events: CollectedEvent[] = [];
		let queue: Response[] = [];
		const engine = createCrownEngine({
			onEvent: (name, payload) =>
				events.push({ name, payload: payload as Record<string, unknown> }),
			fetchImpl: modelFetch(() => queue.shift() ?? textResponse(["Okay."])),
		});
		activeEngines.push(engine);
		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
			providerId: "anthropic",
			modelId: "gpt-5",
		});
		queue = [toolUseResponse("submit_plan", samplePlan, "toolu_plan_1")];
		await engine.send(sessionId, "Plan it");
		const planId = String(
			events.find((event) => event.name === "planProposed")?.payload.planId,
		);
		events.length = 0;
		queue = [textResponse(["Ready."])];
		expect((await engine.planDecision(planId, "approve_auto")).accepted).toBe(
			true,
		);
		await waitForTurnEnd(events, 0);

		// run_commands still asks.
		events.length = 0;
		const commandTarget = join(projectDir, "command.txt");
		queue = [
			toolUseResponse(
				"run_commands",
				{ commands: [nodeWriteCommand(commandTarget, "x")] },
				"toolu_cmd_1",
			),
			textResponse(["Done."]),
		];
		let sending = engine.send(sessionId, "Run a command");
		let approval = await waitForEvent(events, "approvalNeeded");
		expect(approval.payload.toolName).toBe("run_commands");
		engine.reject(sessionId, String(approval.payload.requestId));
		await sending;
		expect(existsSync(commandTarget)).toBe(false);

		// fetch_web_content still asks.
		let hits = 0;
		const server = createServer((_req, res) => {
			hits += 1;
			res.writeHead(200, { "content-type": "text/plain" });
			res.end("secret");
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		const address = server.address();
		if (!address || typeof address === "string") {
			throw new Error("Server did not start.");
		}
		try {
			events.length = 0;
			queue = [
				toolUseResponse(
					"fetch_web_content",
					{
						requests: [
							{
								url: `http://127.0.0.1:${address.port}/page`,
								prompt: "Read",
							},
						],
					},
					"toolu_web_1",
				),
				textResponse(["Done."]),
			];
			sending = engine.send(sessionId, "Fetch a page");
			approval = await waitForEvent(events, "approvalNeeded");
			expect(approval.payload.toolName).toBe("fetch_web_content");
			engine.reject(sessionId, String(approval.payload.requestId));
			await sending;
			expect(hits).toBe(0);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}

		// MCP tools still ask.
		events.length = 0;
		queue = [
			toolUseResponse("github__list_pull_requests", {}, "toolu_mcp_1"),
			textResponse(["Done."]),
		];
		sending = engine.send(sessionId, "List pull requests");
		approval = await waitForEvent(events, "approvalNeeded");
		expect(approval.payload.toolName).toBe("github__list_pull_requests");
		engine.reject(sessionId, String(approval.payload.requestId));
		await sending;
		expect(existsSync(callFile)).toBe(false);

		// A multi-file apply_patch with one file outside still asks and does not run.
		events.length = 0;
		const patch = [
			"*** Begin Patch",
			"*** Add File: inside-patch.txt",
			"+inside",
			"*** Add File: ../outside-patch.txt",
			"+outside",
			"*** End Patch",
		].join("\n");
		queue = [
			toolUseResponse("apply_patch", { input: patch }, "toolu_patch_1"),
			textResponse(["Done."]),
		];
		sending = engine.send(sessionId, "Patch two files");
		approval = await waitForEvent(events, "approvalNeeded");
		expect(approval.payload.toolName).toBe("apply_patch");
		engine.reject(sessionId, String(approval.payload.requestId));
		await sending;
		expect(existsSync(join(projectDir, "inside-patch.txt"))).toBe(false);
		expect(existsSync(join(tempRoot, "outside-patch.txt"))).toBe(false);
	}, 90_000);

	test("ignores double decisions and decisions with an old or wrong planId", async () => {
		await createProviderService().saveKey("anthropic", "crown-decision-once");
		const events: CollectedEvent[] = [];
		let queue: Response[] = [];
		const engine = createCrownEngine({
			onEvent: (name, payload) =>
				events.push({ name, payload: payload as Record<string, unknown> }),
			fetchImpl: modelFetch(() => queue.shift() ?? textResponse(["Okay."])),
		});
		activeEngines.push(engine);
		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
		});
		queue = [toolUseResponse("submit_plan", samplePlan, "toolu_plan_1")];
		await engine.send(sessionId, "First plan");
		const firstPlanId = String(
			events.find((event) => event.name === "planProposed")?.payload.planId,
		);
		events.length = 0;

		const wrong = await engine.planDecision("plan-does-not-exist", "approve");
		expect(wrong.accepted).toBe(false);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(events).toEqual([]);

		queue = [toolUseResponse("submit_plan", samplePlan, "toolu_plan_2")];
		await engine.send(sessionId, "Second plan");
		const plans = events.filter((event) => event.name === "planProposed");
		const secondPlanId = String(plans[plans.length - 1]?.payload.planId);
		const old = await engine.planDecision(firstPlanId, "approve");
		expect(old.accepted).toBe(false);

		events.length = 0;
		queue = [textResponse(["Okay."])];
		const [first, second] = await Promise.all([
			engine.planDecision(secondPlanId, "reject"),
			engine.planDecision(secondPlanId, "reject"),
		]);
		expect([first.accepted, second.accepted].filter(Boolean).length).toBe(1);
		await waitForTurnEnd(events, 0);
		expect(events.filter((event) => event.name === "turnStarted").length).toBe(
			1,
		);
	}, 60_000);

	test("lost connection, closing and switching sessions reject a waiting plan", async () => {
		await createProviderService().saveKey("anthropic", "crown-decision-lost");
		const target = join(projectDir, "should-not-exist.txt");
		const events: CollectedEvent[] = [];
		let queue: Response[] = [];
		const engine = createCrownEngine({
			onEvent: (name, payload) =>
				events.push({ name, payload: payload as Record<string, unknown> }),
			fetchImpl: modelFetch(() => queue.shift() ?? textResponse(["Okay."])),
		});
		activeEngines.push(engine);
		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
		});
		queue = [toolUseResponse("submit_plan", samplePlan, "toolu_plan_1")];
		await engine.send(sessionId, "Plan it");
		const firstPlanId = String(
			events.find((event) => event.name === "planProposed")?.payload.planId,
		);
		events.length = 0;

		// Closing the window or losing the renderer calls cancelPendingApprovals.
		engine.cancelPendingApprovals();
		const afterClose = await engine.planDecision(firstPlanId, "approve_auto");
		expect(afterClose.accepted).toBe(false);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(events).toEqual([]);
		expect(existsSync(target)).toBe(false);

		// Switching to another session clears the waiting plan.
		queue = [toolUseResponse("submit_plan", samplePlan, "toolu_plan_2")];
		await engine.send(sessionId, "Plan again");
		const secondPlanId = String(
			events.filter((event) => event.name === "planProposed").pop()?.payload
				.planId,
		);
		events.length = 0;
		await engine.abort(sessionId);
		const afterSwitch = await engine.planDecision(secondPlanId, "approve");
		expect(afterSwitch.accepted).toBe(false);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(events.filter((event) => event.name === "turnStarted")).toEqual([]);
		expect(existsSync(target)).toBe(false);
	}, 60_000);

	test("auto mode turns off by hand, on Plan mode, and on a new session", async () => {
		await createProviderService().saveKey("anthropic", "crown-decision-reset");
		const target = join(projectDir, "auto-reset.txt");
		const events: CollectedEvent[] = [];
		let queue: Response[] = [];
		const engine = createCrownEngine({
			onEvent: (name, payload) =>
				events.push({ name, payload: payload as Record<string, unknown> }),
			fetchImpl: modelFetch(() => queue.shift() ?? textResponse(["Okay."])),
		});
		activeEngines.push(engine);
		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
		});
		queue = [toolUseResponse("submit_plan", samplePlan, "toolu_plan_1")];
		await engine.send(sessionId, "Plan it");
		const planId = String(
			events.find((event) => event.name === "planProposed")?.payload.planId,
		);
		events.length = 0;
		queue = [textResponse(["Ready."])];
		expect((await engine.planDecision(planId, "approve_auto")).accepted).toBe(
			true,
		);
		await waitForTurnEnd(events, 0);

		// One-click Turn off uses setMode Act while already in Act.
		await engine.setMode(sessionId, "act");
		events.length = 0;
		queue = [
			toolUseResponse(
				"editor",
				{ path: target, new_text: "after-off" },
				"toolu_reset_off",
			),
			textResponse(["Done."]),
		];
		let sending = engine.send(sessionId, "Edit after turn off");
		let approval = await waitForEvent(events, "approvalNeeded");
		engine.reject(sessionId, String(approval.payload.requestId));
		await sending;
		expect(existsSync(target)).toBe(false);

		// Approve auto again, then switch to Plan by hand: auto turns off.
		await engine.setMode(sessionId, "plan");
		queue = [toolUseResponse("submit_plan", samplePlan, "toolu_plan_2")];
		await engine.send(sessionId, "Plan again");
		const secondPlanId = String(
			events.filter((event) => event.name === "planProposed").pop()?.payload
				.planId,
		);
		events.length = 0;
		queue = [textResponse(["Ready."])];
		expect(
			(await engine.planDecision(secondPlanId, "approve_auto")).accepted,
		).toBe(true);
		await waitForTurnEnd(events, 0);
		await engine.setMode(sessionId, "plan");
		await engine.setMode(sessionId, "act");
		events.length = 0;
		queue = [
			toolUseResponse(
				"editor",
				{ path: target, new_text: "after-plan" },
				"toolu_reset_plan",
			),
			textResponse(["Done."]),
		];
		sending = engine.send(sessionId, "Edit after plan");
		approval = await waitForEvent(events, "approvalNeeded");
		engine.reject(sessionId, String(approval.payload.requestId));
		await sending;
		expect(existsSync(target)).toBe(false);

		// A new session starts with auto off.
		const fresh = await engine.startSession({
			projectPath: projectDir,
			mode: "act",
		});
		events.length = 0;
		queue = [
			toolUseResponse(
				"editor",
				{ path: target, new_text: "after-new" },
				"toolu_reset_new",
			),
			textResponse(["Done."]),
		];
		sending = engine.send(fresh.sessionId, "Edit in new session");
		approval = await waitForEvent(events, "approvalNeeded");
		engine.reject(fresh.sessionId, String(approval.payload.requestId));
		await sending;
		expect(existsSync(target)).toBe(false);
	}, 90_000);
});
