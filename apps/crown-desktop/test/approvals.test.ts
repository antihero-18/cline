import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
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

const activeEngines: CrownEngine[] = [];

function createSessionEngine(
	events: CollectedEvent[],
	mock: MockModel,
): CrownEngine {
	const engine = createCrownEngine({
		onEvent: (name, payload) =>
			events.push({ name, payload: payload as Record<string, unknown> }),
		fetchImpl: modelFetch(mock),
	});
	activeEngines.push(engine);
	return engine;
}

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

let tempRoot = "";
let projectDir = "";
let mcpSettingsPath = "";

beforeEach(() => {
	tempRoot = mkdtempSync(join(tmpdir(), "crown-approval-test-"));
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

describe("Approval rules", () => {
	test("read_files and search_codebase run without asking", async () => {
		const apiKey = "crown-approval-read-0001";
		await createProviderService().saveKey("anthropic", apiKey);
		let calls = 0;
		const events: CollectedEvent[] = [];
		const engine = createSessionEngine(events, () => {
			calls += 1;
			if (calls === 1) {
				return toolUseResponse(
					"read_files",
					{ files: [{ path: join(projectDir, "README.md") }] },
					"toolu_read_1",
				);
			}
			if (calls === 2) {
				return toolUseResponse(
					"search_codebase",
					{ queries: ["Crown"] },
					"toolu_search_1",
				);
			}
			return textResponse(["Done."]);
		});
		try {
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
			});
			await engine.send(sessionId, "Read the project");

			expect(events.filter((event) => event.name === "approvalNeeded")).toEqual(
				[],
			);
			const started = events
				.filter((event) => event.name === "toolStarted")
				.map((event) => event.payload.toolName);
			expect(started).toEqual(["read_files", "search_codebase"]);
			const finished = events.filter((event) => event.name === "toolFinished");
			expect(finished.length).toBe(2);
			expect(finished.every((event) => event.payload.isError === false)).toBe(
				true,
			);
			expect(JSON.stringify(events)).not.toContain(apiKey);
		} finally {
			await engine.dispose();
		}
	}, 60_000);

	test("asks before editor edits; reject means the file is not changed", async () => {
		const apiKey = "crown-approval-editor-0002";
		await createProviderService().saveKey("anthropic", apiKey);
		const target = join(projectDir, "note.txt");
		writeFileSync(target, "original\n");
		const events: CollectedEvent[] = [];
		let calls = 0;
		const engine = createSessionEngine(events, () => {
			calls += 1;
			if (calls === 1) {
				return toolUseResponse(
					"editor",
					{ path: target, old_text: "original", new_text: "changed" },
					"toolu_edit_1",
				);
			}
			return textResponse(["Okay."]);
		});
		try {
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
				mode: "act",
			});
			const sending = engine.send(sessionId, "Edit the note");
			const approval = await waitForEvent(events, "approvalNeeded");
			expect(approval.payload.toolName).toBe("editor");
			expect(approval.payload.input).toEqual({
				path: target,
				old_text: "original",
				new_text: "changed",
			});
			expect(readFileSync(target, "utf8")).toBe("original\n");

			// The mode toggle cannot change while the turn is running.
			await expect(engine.setMode(sessionId, "plan")).rejects.toThrow(
				"still working",
			);

			engine.reject(sessionId, String(approval.payload.requestId));
			await sending;

			expect(readFileSync(target, "utf8")).toBe("original\n");
			const finished = events.find((event) => event.name === "toolFinished");
			expect(finished?.payload.isError).toBe(true);
			expect(JSON.stringify(finished?.payload.result)).toContain(
				"rejected by the user",
			);
			expect(JSON.stringify(events)).not.toContain(apiKey);
		} finally {
			await engine.dispose();
		}
	}, 60_000);

	test("editor edits run only after Approve", async () => {
		await createProviderService().saveKey(
			"anthropic",
			"crown-approval-edit-run",
		);
		const target = join(projectDir, "created.txt");
		const events: CollectedEvent[] = [];
		let calls = 0;
		const engine = createSessionEngine(events, () => {
			calls += 1;
			if (calls === 1) {
				return toolUseResponse(
					"editor",
					{ path: target, new_text: "hello\n" },
					"toolu_edit_2",
				);
			}
			return textResponse(["Created."]);
		});
		try {
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
				mode: "act",
			});
			const sending = engine.send(sessionId, "Create the file");
			const approval = await waitForEvent(events, "approvalNeeded");
			expect(existsSync(target)).toBe(false);
			engine.approve(sessionId, String(approval.payload.requestId));
			await sending;
			expect(readFileSync(target, "utf8").replace(/\r\n/g, "\n")).toBe(
				"hello\n",
			);
		} finally {
			await engine.dispose();
		}
	}, 60_000);

	test("asks before apply_patch; approve applies the patch", async () => {
		await createProviderService().saveKey("anthropic", "crown-approval-patch");
		const patch = [
			"*** Begin Patch",
			"*** Add File: patched.txt",
			"+patched content",
			"*** End Patch",
		].join("\n");
		const events: CollectedEvent[] = [];
		let calls = 0;
		const engine = createSessionEngine(events, (_url, body) => {
			calls += 1;
			if (calls === 1) {
				expect(body).toContain('"name":"apply_patch"');
				return toolUseResponse(
					"apply_patch",
					{ input: patch },
					"toolu_patch_1",
				);
			}
			return textResponse(["Patched."]);
		});
		try {
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
				mode: "act",
				providerId: "anthropic",
				modelId: "gpt-5",
			});
			const sending = engine.send(sessionId, "Patch the project");
			const approval = await waitForEvent(events, "approvalNeeded");
			expect(approval.payload.toolName).toBe("apply_patch");
			expect(existsSync(join(projectDir, "patched.txt"))).toBe(false);
			engine.approve(sessionId, String(approval.payload.requestId));
			await sending;
			expect(readFileSync(join(projectDir, "patched.txt"), "utf8")).toContain(
				"patched content",
			);
		} finally {
			await engine.dispose();
		}
	}, 60_000);

	test("asks before run_commands; reject does not run and approve runs", async () => {
		await createProviderService().saveKey(
			"anthropic",
			"crown-approval-command",
		);
		const rejectedPath = join(projectDir, "rejected.txt");
		const approvedPath = join(projectDir, "approved.txt");
		const events: CollectedEvent[] = [];
		let calls = 0;
		const engine = createSessionEngine(events, () => {
			calls += 1;
			if (calls === 1) {
				return toolUseResponse(
					"run_commands",
					{ commands: [nodeWriteCommand(rejectedPath, "bad")] },
					"toolu_cmd_1",
				);
			}
			if (calls === 2) {
				return toolUseResponse(
					"run_commands",
					{ commands: [nodeWriteCommand(approvedPath, "ok")] },
					"toolu_cmd_2",
				);
			}
			return textResponse(["Done."]);
		});
		try {
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
				mode: "act",
			});
			const sending = engine.send(sessionId, "Write files");
			const first = await waitForEvent(events, "approvalNeeded", 1);
			expect(first.payload.toolName).toBe("run_commands");
			engine.reject(sessionId, String(first.payload.requestId));

			const second = await waitForEvent(events, "approvalNeeded", 2);
			expect(existsSync(rejectedPath)).toBe(false);
			expect(second.payload.input).toEqual({
				commands: [nodeWriteCommand(approvedPath, "ok")],
			});
			engine.approve(sessionId, String(second.payload.requestId));
			await sending;

			expect(existsSync(rejectedPath)).toBe(false);
			expect(readFileSync(approvedPath, "utf8").trim()).toBe("ok");
		} finally {
			await engine.dispose();
		}
	}, 60_000);

	test("asks before fetch_web_content; reject means it does not fetch", async () => {
		await createProviderService().saveKey("anthropic", "crown-approval-web");
		let hits = 0;
		const onRequest = createServer((_req, res) => {
			hits += 1;
			res.writeHead(200, { "content-type": "text/plain" });
			res.end("secret");
		});
		await new Promise<void>((resolve) =>
			onRequest.listen(0, "127.0.0.1", resolve),
		);
		const address = onRequest.address();
		if (!address || typeof address === "string") {
			throw new Error("Server did not start.");
		}
		const url = `http://127.0.0.1:${address.port}/page`;
		const events: CollectedEvent[] = [];
		let calls = 0;
		const engine = createSessionEngine(events, () => {
			calls += 1;
			if (calls === 1) {
				return toolUseResponse(
					"fetch_web_content",
					{ requests: [{ url, prompt: "Read the page" }] },
					"toolu_web_1",
				);
			}
			return textResponse(["Skipped."]);
		});
		try {
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
				mode: "act",
			});
			const sending = engine.send(sessionId, "Fetch the page");
			const approval = await waitForEvent(events, "approvalNeeded");
			expect(approval.payload.toolName).toBe("fetch_web_content");
			expect(JSON.stringify(approval.payload.input)).toContain(url);
			engine.reject(sessionId, String(approval.payload.requestId));
			await sending;
			expect(hits).toBe(0);
			const finished = events.find((event) => event.name === "toolFinished");
			expect(finished?.payload.isError).toBe(true);
			expect(JSON.stringify(finished?.payload.result)).toContain(
				"rejected by the user",
			);
		} finally {
			await engine.dispose();
			await new Promise<void>((resolve) => onRequest.close(() => resolve()));
		}
	}, 60_000);

	test("ask_question shows the question in chat and takes an answer without approval", async () => {
		await createProviderService().saveKey("anthropic", "crown-approval-ask");
		const events: CollectedEvent[] = [];
		let calls = 0;
		const engine = createSessionEngine(events, () => {
			calls += 1;
			if (calls === 1) {
				return toolUseResponse(
					"ask_question",
					{
						question: "Which file should I read?",
						options: ["README.md", "package.json"],
					},
					"toolu_ask_1",
				);
			}
			return textResponse(["Read it."]);
		});
		try {
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
			});
			const sending = engine.send(sessionId, "Ask me first");
			const question = await waitForEvent(events, "questionAsked");
			expect(question.payload.question).toBe("Which file should I read?");
			expect(question.payload.options).toEqual(["README.md", "package.json"]);
			expect(events.filter((event) => event.name === "approvalNeeded")).toEqual(
				[],
			);
			engine.answerQuestion(
				sessionId,
				String(question.payload.requestId),
				"README.md",
			);
			await sending;
			const finished = events.find((event) => event.name === "toolFinished");
			expect(finished?.payload.isError).toBe(false);
			expect(JSON.stringify(finished?.payload.result)).toContain("README.md");
		} finally {
			await engine.dispose();
		}
	}, 60_000);

	test("asks before every MCP tool, including GitHub; reject means it does not run", async () => {
		const apiKey = "crown-approval-mcp-0003";
		await createProviderService().saveKey("anthropic", apiKey);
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
		let calls = 0;
		const engine = createSessionEngine(events, () => {
			calls += 1;
			if (calls === 1) {
				return toolUseResponse("github__list_pull_requests", {}, "toolu_mcp_1");
			}
			return textResponse(["Okay."]);
		});
		try {
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
				mode: "act",
			});
			const sending = engine.send(sessionId, "List my open pull requests");
			const approval = await waitForEvent(events, "approvalNeeded");
			expect(approval.payload.toolName).toBe("github__list_pull_requests");
			expect(existsSync(callFile)).toBe(false);
			engine.reject(sessionId, String(approval.payload.requestId));
			await sending;
			expect(existsSync(callFile)).toBe(false);
			const finished = events.find((event) => event.name === "toolFinished");
			expect(finished?.payload.isError).toBe(true);
			expect(JSON.stringify(finished?.payload.result)).toContain(
				"rejected by the user",
			);
			expect(JSON.stringify(events)).not.toContain(apiKey);
		} finally {
			await engine.dispose();
		}
	}, 60_000);

	test("a lost connection rejects a waiting approval and the tool does not run", async () => {
		await createProviderService().saveKey("anthropic", "crown-approval-lost");
		const target = join(projectDir, "lost.txt");
		const events: CollectedEvent[] = [];
		let calls = 0;
		const engine = createSessionEngine(events, () => {
			calls += 1;
			if (calls === 1) {
				return toolUseResponse(
					"editor",
					{ path: target, new_text: "lost" },
					"toolu_lost_1",
				);
			}
			return textResponse(["Okay."]);
		});
		try {
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
				mode: "act",
			});
			const sending = engine.send(sessionId, "Write the file");
			await waitForEvent(events, "approvalNeeded");
			engine.cancelPendingApprovals();
			await sending;
			expect(existsSync(target)).toBe(false);
			const finished = events.find((event) => event.name === "toolFinished");
			expect(finished?.payload.isError).toBe(true);
			expect(JSON.stringify(finished?.payload.result)).toContain(
				"rejected by the user",
			);
		} finally {
			await engine.dispose();
		}
	}, 60_000);
});

describe("Plan and Act", () => {
	test("plan mode cannot change files; Switch to Act runs the same command after approval", async () => {
		await createProviderService().saveKey("anthropic", "crown-plan-mode");
		const target = join(projectDir, "plan-file.txt");
		const command = nodeWriteCommand(target, "ok");
		const requestBodies: string[] = [];
		const events: CollectedEvent[] = [];
		let calls = 0;
		const engine = createSessionEngine(events, (_url, body) => {
			requestBodies.push(body);
			calls += 1;
			if (calls === 1 || calls === 3) {
				return toolUseResponse(
					"run_commands",
					{ commands: [command] },
					`toolu_plan_${calls}`,
				);
			}
			return textResponse(["Done."]);
		});
		try {
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
			});
			await engine.send(sessionId, "Change the file");

			// Plan is the default mode and Connor has no tool that switches it.
			expect(requestBodies[0]).not.toMatch(/set_?mode|switch_?mode/i);
			expect(existsSync(target)).toBe(false);
			expect(events.filter((event) => event.name === "approvalNeeded")).toEqual(
				[],
			);
			const planFinished = events.find(
				(event) => event.name === "toolFinished",
			);
			expect(planFinished?.payload.isError).toBe(true);
			expect(JSON.stringify(planFinished?.payload.result)).toContain(
				"Plan mode is read-only",
			);

			events.length = 0;
			await engine.setMode(sessionId, "act");
			const sending = engine.send(sessionId, "Now change it");
			const approval = await waitForEvent(events, "approvalNeeded");
			expect(approval.payload.toolName).toBe("run_commands");
			engine.approve(sessionId, String(approval.payload.requestId));
			await sending;
			expect(existsSync(target)).toBe(true);
		} finally {
			await engine.dispose();
		}
	}, 60_000);

	test("plan mode refuses commands outside the read-only allowlist without an approval card", async () => {
		await createProviderService().saveKey(
			"anthropic",
			"crown-plan-refuse-list",
		);
		const refusedCommands = [
			'Set-Content demo.txt "hello"',
			'set-content demo.txt "hello"',
			'Add-Content demo.txt "hello"',
			"Out-File demo.txt",
			"out-file demo.txt",
			"New-Item demo.txt",
			"new-item demo.txt",
			"dir > demo.txt",
			"dir >> demo.txt",
			"type README.md < demo.txt",
			"dir | Out-File demo.txt",
			"@'\nhello\n'@ | Set-Content demo.txt",
			"node -e \"require('fs').writeFileSync('demo.txt','x')\"",
			"python -c \"open('demo.txt','w').write('x')\"",
			"Invoke-WebRequest https://example.com -OutFile demo.txt",
			"invoke-webrequest https://example.com -outfile demo.txt",
			"git commit -m test",
			"git checkout main",
			"GIT COMMIT -m test",
			"rm demo.txt",
			"del demo.txt",
			"DEL demo.txt",
			"mkdir newdir",
			"cmd /c dir",
			"cmd /c del demo.txt",
			"cmd.exe /c mkdir newdir",
			"CMD /C del demo.txt",
			"dir\nnode -e \"require('fs').writeFileSync('demo.txt','x')\"",
		];
		const events: CollectedEvent[] = [];
		let pendingCommand: string | null = null;
		let toolServed = false;
		let callCount = 0;
		const engine = createSessionEngine(events, () => {
			if (pendingCommand !== null && !toolServed) {
				toolServed = true;
				callCount += 1;
				return toolUseResponse(
					"run_commands",
					{ commands: [pendingCommand] },
					`toolu_refuse_${callCount}`,
				);
			}
			return textResponse(["Done."]);
		});
		try {
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
			});
			for (const command of refusedCommands) {
				pendingCommand = command;
				toolServed = false;
				events.length = 0;
				await engine.send(sessionId, `Run: ${command}`);
				expect(
					events.filter((event) => event.name === "approvalNeeded"),
				).toEqual([]);
				const finished = events.find((event) => event.name === "toolFinished");
				expect(finished?.payload.isError).toBe(true);
				expect(String(finished?.payload.result).toLowerCase()).toContain(
					"plan mode",
				);
			}
			expect(existsSync(join(projectDir, "demo.txt"))).toBe(false);
			expect(existsSync(join(projectDir, "newdir"))).toBe(false);
		} finally {
			await engine.dispose();
		}
	}, 120_000);

	test("plan mode still allows allowlisted read-only commands through approval", async () => {
		await createProviderService().saveKey("anthropic", "crown-plan-allow-list");
		const allowedCommands = [
			"dir",
			"DIR",
			"Get-ChildItem",
			"GET-CHILDITEM -Force",
			"git status",
			"GIT STATUS",
			"ls",
			"PWD",
			"type README.md",
			"cat README.md",
			"Get-Content README.md",
			"get-content README.md",
			"where node",
			"rg Crown",
			"git log",
			"git diff",
			"git show",
			"git branch",
			"git branch -a",
		];
		const events: CollectedEvent[] = [];
		let pendingCommand: string | null = null;
		let toolServed = false;
		let callCount = 0;
		const engine = createSessionEngine(events, () => {
			if (pendingCommand !== null && !toolServed) {
				toolServed = true;
				callCount += 1;
				return toolUseResponse(
					"run_commands",
					{ commands: [pendingCommand] },
					`toolu_allow_${callCount}`,
				);
			}
			return textResponse(["Done."]);
		});
		try {
			const { sessionId } = await engine.startSession({
				projectPath: projectDir,
			});
			for (const command of allowedCommands) {
				pendingCommand = command;
				toolServed = false;
				events.length = 0;
				const sending = engine.send(sessionId, `Run: ${command}`);
				const approval = await waitForEvent(events, "approvalNeeded");
				expect(approval.payload.toolName).toBe("run_commands");
				expect(approval.payload.input).toEqual({ commands: [command] });
				engine.reject(sessionId, String(approval.payload.requestId));
				await sending;
				const finished = events.find((event) => event.name === "toolFinished");
				expect(JSON.stringify(finished?.payload.result)).toContain(
					"rejected by the user",
				);
			}
		} finally {
			await engine.dispose();
		}
	}, 120_000);
});
