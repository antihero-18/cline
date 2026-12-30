import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

function requestUrl(input: string | URL | Request): string {
	return typeof input === "string"
		? input
		: input instanceof URL
			? input.toString()
			: input.url;
}

function requestBody(init?: RequestInit): string {
	return typeof init?.body === "string" ? init.body : "";
}

interface CollectedEvent {
	name: string;
	payload: Record<string, unknown>;
}

const samplePlan = {
	summary: "Add a greeting file.",
	steps: ["Create greeting.ts", "Export a greet function"],
	files: ["greeting.ts"],
	questions: [],
	verification: "Run the unit test for greet.",
};

let tempRoot = "";
let projectDir = "";
let readmePath = "";
const activeEngines: CrownEngine[] = [];

function createTestEngine(options: {
	onEvent: (name: string, payload: unknown) => void;
	fetchImpl: typeof fetch;
}): CrownEngine {
	const engine = createCrownEngine(options);
	activeEngines.push(engine);
	return engine;
}

beforeEach(() => {
	tempRoot = mkdtempSync(join(tmpdir(), "crown-plan-test-"));
	projectDir = join(tempRoot, "demo-project");
	mkdirSync(projectDir, { recursive: true });
	readmePath = join(projectDir, "README.md");
	writeFileSync(readmePath, "Crown demo project.\n");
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

describe("submit_plan tool", () => {
	test("exists in Plan mode and not in Act mode", async () => {
		await createProviderService().saveKey("anthropic", "crown-plan-mode-key");
		const requestBodies: string[] = [];
		const mockFetch = async (
			input: string | URL | Request,
			init?: RequestInit,
		): Promise<Response> => {
			if (!requestUrl(input).includes("/messages")) {
				return new Response("Not found", { status: 404 });
			}
			requestBodies.push(requestBody(init));
			return textResponse(["Ready."]);
		};
		const engine = createTestEngine({
			onEvent: () => undefined,
			fetchImpl: mockFetch as unknown as typeof fetch,
		});

		const plan = await engine.startSession({ projectPath: projectDir });
		await engine.send(plan.sessionId, "Plan a change");

		const planBody = JSON.parse(requestBodies[0] ?? "{}");
		const planToolNames = Array.isArray(planBody.tools)
			? planBody.tools.map((tool: { name?: string }) => tool.name)
			: [];
		expect(planToolNames).toContain("submit_plan");
		expect(requestBodies[0]).toContain("submit_plan");

		const act = await engine.startSession({
			projectPath: projectDir,
			mode: "act",
		});
		await engine.send(act.sessionId, "Make the change");

		const actBody = requestBodies[1] ?? "";
		const parsedActBody = JSON.parse(actBody || "{}");
		const actToolNames = Array.isArray(parsedActBody.tools)
			? parsedActBody.tools.map((tool: { name?: string }) => tool.name)
			: [];
		expect(actToolNames).not.toContain("submit_plan");
		expect(actBody).not.toContain("submit_plan");
	}, 60_000);

	test("emits planProposed with the plan and ends the turn", async () => {
		await createProviderService().saveKey("anthropic", "crown-plan-event-key");
		const requestBodies: string[] = [];
		const mockFetch = async (
			input: string | URL | Request,
			init?: RequestInit,
		): Promise<Response> => {
			if (!requestUrl(input).includes("/messages")) {
				return new Response("Not found", { status: 404 });
			}
			const body = requestBody(init);
			requestBodies.push(body);
			if (body.includes('"tool_result"')) {
				return textResponse(["I kept working."]);
			}
			return toolUseResponse("submit_plan", samplePlan, "toolu_plan_1");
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

		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
		});
		await engine.send(sessionId, "Plan the greeting file");

		const proposed = events.filter((event) => event.name === "planProposed");
		expect(proposed.length).toBe(1);
		expect(proposed[0]?.payload.sessionId).toBe(sessionId);
		expect(typeof proposed[0]?.payload.planId).toBe("string");
		expect(proposed[0]?.payload.plan).toEqual(samplePlan);
		expect(events.some((event) => event.name === "approvalNeeded")).toBe(false);
		expect(events.some((event) => event.name === "turnFinished")).toBe(true);
		const proposedIndex = events.findIndex(
			(event) => event.name === "planProposed",
		);
		const finishedIndex = events.findIndex(
			(event) => event.name === "turnFinished",
		);
		expect(finishedIndex).toBeGreaterThan(proposedIndex);
		// No model step runs after submit_plan.
		expect(requestBodies.length).toBe(1);
	}, 60_000);

	test("a new plan replaces the earlier one with a fresh id", async () => {
		await createProviderService().saveKey(
			"anthropic",
			"crown-plan-replace-key",
		);
		let nextPlan: unknown = samplePlan;
		let servePlan = true;
		let callCount = 0;
		const mockFetch = async (
			input: string | URL | Request,
		): Promise<Response> => {
			if (!requestUrl(input).includes("/messages")) {
				return new Response("Not found", { status: 404 });
			}
			if (!servePlan) {
				return textResponse(["Done."]);
			}
			servePlan = false;
			callCount += 1;
			return toolUseResponse(
				"submit_plan",
				nextPlan,
				`toolu_plan_replace_${callCount}`,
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

		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
		});
		await engine.send(sessionId, "First plan");

		const secondPlan = {
			...samplePlan,
			summary: "Add a second greeting file.",
			files: ["greeting-two.ts"],
		};
		nextPlan = secondPlan;
		servePlan = true;
		await engine.send(sessionId, "Second plan");

		const proposed = events.filter((event) => event.name === "planProposed");
		expect(proposed.length).toBe(2);
		expect(proposed[0]?.payload.planId).not.toBe(proposed[1]?.payload.planId);
		expect(proposed[1]?.payload.plan).toEqual(secondPlan);
	}, 60_000);

	test("rejects missing summary and oversized arrays with a clear error and no event", async () => {
		await createProviderService().saveKey(
			"anthropic",
			"crown-plan-invalid-key",
		);
		let nextPlan: unknown = {
			steps: ["Do the work"],
			files: [],
			questions: [],
			verification: "Check it.",
		};
		let servePlan = true;
		let callCount = 0;
		const mockFetch = async (
			input: string | URL | Request,
		): Promise<Response> => {
			if (!requestUrl(input).includes("/messages")) {
				return new Response("Not found", { status: 404 });
			}
			if (!servePlan) {
				return textResponse(["Done."]);
			}
			servePlan = false;
			callCount += 1;
			return toolUseResponse(
				"submit_plan",
				nextPlan,
				`toolu_invalid_${callCount}`,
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

		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
		});

		await engine.send(sessionId, "Plan without a summary");
		expect(events.filter((event) => event.name === "planProposed")).toEqual([]);
		const missingSummary = events.find(
			(event) => event.name === "toolFinished",
		);
		expect(missingSummary?.payload.isError).toBe(true);
		expect(String(missingSummary?.payload.result)).toContain("summary");
		expect(String(missingSummary?.payload.result)).toContain(
			"Invalid submit_plan input",
		);

		events.length = 0;
		nextPlan = {
			...samplePlan,
			steps: Array.from({ length: 51 }, (_, index) => `Step ${index + 1}`),
		};
		servePlan = true;
		await engine.send(sessionId, "Plan with too many steps");
		expect(events.filter((event) => event.name === "planProposed")).toEqual([]);
		const oversized = events.find((event) => event.name === "toolFinished");
		expect(oversized?.payload.isError).toBe(true);
		expect(String(oversized?.payload.result)).toContain("steps");
		expect(String(oversized?.payload.result)).toContain(
			"Invalid submit_plan input",
		);
	}, 60_000);

	test("changes no files", async () => {
		await createProviderService().saveKey("anthropic", "crown-plan-files-key");
		const mockFetch = async (
			input: string | URL | Request,
			init?: RequestInit,
		): Promise<Response> => {
			if (!requestUrl(input).includes("/messages")) {
				return new Response("Not found", { status: 404 });
			}
			if (requestBody(init).includes('"tool_result"')) {
				return textResponse(["I kept working."]);
			}
			return toolUseResponse("submit_plan", samplePlan, "toolu_plan_files");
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

		const beforeNames = readdirSync(projectDir).sort();
		const beforeReadme = readFileSync(readmePath, "utf8");

		const { sessionId } = await engine.startSession({
			projectPath: projectDir,
		});
		await engine.send(sessionId, "Plan the greeting file");

		expect(events.filter((event) => event.name === "planProposed").length).toBe(
			1,
		);
		expect(readdirSync(projectDir).sort()).toEqual(beforeNames);
		expect(readdirSync(projectDir)).toEqual(["README.md"]);
		expect(readFileSync(readmePath, "utf8")).toBe(beforeReadme);
	}, 60_000);
});
