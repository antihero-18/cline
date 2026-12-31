import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
	ClineCore,
	type CoreSessionEvent,
	CoreSessionService,
	ProviderSettingsManager,
	SqliteSessionStore,
} from "@cline/core";
import { getModelsForProvider, getProvider } from "@cline/llms";
import type {
	AgentTool,
	MessageWithMetadata,
	ToolApprovalRequest,
	ToolApprovalResult,
	ToolPolicy,
} from "@cline/shared";
import {
	buildClineSystemPrompt,
	createTool,
	USER_REJECTED_TOOL_REASON,
	zodToJsonSchema,
} from "@cline/shared";
import type {
	ChatMessage,
	ModelSelection,
	OpenedProject,
	PlanDecision,
	PlanDecisionResult,
	ProjectSession,
	ProposedPlan,
	SessionMode,
	TurnPhase,
} from "../shared/api";
import { type EngineEventName, submitPlanInputSchema } from "../shared/ipc";
import {
	CROWN_PROVIDERS,
	type ProviderId,
	pickDefaultModelId,
	supportsThinkingLevel,
	type ThinkingLevel,
} from "../shared/providers";
import { allTargetsInsideProject } from "./auto-approve";
import { redactSecrets } from "./redact";
import { toChatMessages } from "./transcript";

export type EngineEventSink = (name: EngineEventName, payload: unknown) => void;

interface SessionModel {
	providerId: ProviderId;
	modelId: string;
	thinkingLevel?: ThinkingLevel;
}

interface LiveSessionModel extends SessionModel {
	mode: SessionMode;
	projectPath: string;
	autoApprove: boolean;
}

function resolveThinkingLevel(
	providerId: ProviderId,
	modelId: string,
	requested?: ThinkingLevel,
): ThinkingLevel | undefined {
	if (!supportsThinkingLevel(providerId, modelId)) {
		return undefined;
	}
	return requested ?? "low";
}

interface PendingApproval {
	sessionId: string;
	resolve: (result: ToolApprovalResult) => void;
}

interface PendingQuestion {
	sessionId: string;
	resolve: (answer: string) => void;
}

type StoredMessage = MessageWithMetadata;

export interface CrownEngine {
	openProject(path: string): Promise<OpenedProject>;
	listSessions(projectPath: string): Promise<ProjectSession[]>;
	readMessages(sessionId: string): Promise<ChatMessage[]>;
	startSession(input: {
		projectPath: string;
		providerId?: string;
		modelId?: string;
		thinkingLevel?: ThinkingLevel;
		mode?: SessionMode;
	}): Promise<{ sessionId: string }>;
	send(
		sessionId: string,
		text: string,
		selection?: ModelSelection,
	): Promise<void>;
	abort(sessionId: string): Promise<void>;
	setMode(sessionId: string, mode: SessionMode): Promise<void>;
	approve(sessionId: string, requestId: string): void;
	reject(sessionId: string, requestId: string): void;
	planDecision(
		planId: string,
		decision: PlanDecision,
		comment?: string,
	): Promise<PlanDecisionResult>;
	answerQuestion(sessionId: string, requestId: string, answer: string): void;
	cancelPendingApprovals(): void;
	dispose(): Promise<void>;
}

export interface CrownEngineOptions {
	onEvent: EngineEventSink;
	/** Test hook. Production uses the engine's default fetch. */
	fetchImpl?: typeof fetch;
	/** How long a model turn may run before Crown stops it. */
	requestTimeoutMs?: number;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;
const DEFAULT_MODE: SessionMode = "plan";

// The engine auto-approves unless told otherwise. Reads run freely; every other
// tool, including MCP tools and tools added later, asks first.
const CONNOR_TOOL_POLICIES: Record<string, ToolPolicy> = {
	"*": { autoApprove: false },
	read_files: { autoApprove: true },
	search_codebase: { autoApprove: true },
	ask_question: { autoApprove: true },
	submit_plan: { autoApprove: true },
};

const CONNOR_IDENTITY_RULES = `# Identity

You are Connor, the coding agent inside Crown. You are not Cline and you do not call yourself Cline. You are calm and direct. You say what you are about to do before you do it. You admit mistakes. You never claim something worked without seeing the result. You use no hype and no emoji.

If asked what you run on, say that Crown is built on the open-source Cline engine.

Never call yourself Cline.`;
const TIMEOUT_MESSAGE =
	"The model did not answer in time, so the request was stopped. Try again.";
const PLAN_MODE_RULES = `# Plan mode

You are in Plan mode. Explore the project with read-only tools. Do not write code, edit files, or run commands that change anything. Do not claim that you made changes.

When you have enough information, you MUST end your reply by calling the submit_plan tool with the complete plan. Do not write the plan as plain chat text. Put the summary, ordered steps, files to create or change, open questions, and verification in the tool input. After submit_plan succeeds, stop and wait for the user to review the plan.`;
const SUBMIT_PLAN_TOOL_DESCRIPTION =
	"Submit the finished implementation plan for user review. Use this only in Plan mode, as the last step of the turn. It does not change any files. The plan waits for the user to approve or revise it.";

interface ActiveSend {
	aborted: boolean;
	silenced: boolean;
	hadError: boolean;
	visibleOutput: boolean;
	modelId?: string;
	modelName?: string;
	lastPhase?: TurnPhase;
	lastPhaseTool?: string;
	interrupt: () => void;
}

function errorMessage(error: unknown): string {
	if (error instanceof Error && error.message.trim()) {
		return error.message;
	}
	if (typeof error === "string" && error.trim()) {
		return error;
	}
	return "Connor could not finish the request.";
}

function rejectedPlanMessage(comment?: string): string {
	const reason = comment?.trim();
	return reason
		? `The plan was rejected. Reason: ${reason}`
		: "The plan was rejected.";
}

function approvedPlanMessage(comment?: string): string {
	const note = comment?.trim();
	return note
		? `Plan approved. Comment: ${note}. Go ahead.`
		: "Plan approved. Go ahead.";
}

function buildConnorSystemPrompt(
	projectPath: string,
	mode: SessionMode,
): string {
	const base = buildClineSystemPrompt({
		ide: "Terminal Shell",
		workspaceRoot: projectPath,
		mode,
		providerId: "",
		platform: process.platform || "unknown",
		rules: CONNOR_IDENTITY_RULES,
	});
	// Replace the upstream identity line so the model does not read "You are Cline".
	const prompt = base.replace(/You are Cline/g, "You are Connor").trim();
	// Act mode must not mention submit_plan, and the tool does not exist there.
	return mode === "plan" ? `${prompt}\n\n${PLAN_MODE_RULES}` : prompt;
}

function providerLabel(providerId: string): string {
	return CROWN_PROVIDERS.find((p) => p.id === providerId)?.label ?? providerId;
}

function planModeCommandAllowed(command: string): boolean {
	const trimmed = command.trim();
	if (!trimmed) return false;
	// A newline can start a second command on a shell.
	if (/[\r\n\0]/.test(trimmed)) return false;
	// Disallowed fragments: redirections, pipes, chaining, substitution, here-strings, variable assignment, -OutFile.
	if (/[<>]/.test(trimmed)) return false;
	if (/[&;|`]/.test(trimmed)) return false;
	if (/\$\(/.test(trimmed)) return false;
	if (/\$\w+\s*=/.test(trimmed)) return false;
	if (/@['"]/.test(trimmed)) return false;
	if (/-outfile\b/i.test(trimmed)) return false;
	if (/--output(=|\s|$)/i.test(trimmed)) return false;
	// Allowed commands only.
	const allowed = new Set([
		"dir",
		"ls",
		"get-childitem",
		"type",
		"cat",
		"get-content",
		"pwd",
		"where",
		"rg",
	]);
	const parts = trimmed.split(/\s+/);
	const cmd = (parts[0] ?? "").toLowerCase();
	if (allowed.has(cmd)) {
		// rg --pre runs an arbitrary command on each file.
		if (cmd === "rg" && /(^|\s)--pre(=|\s|$)/i.test(trimmed)) return false;
		return true;
	}
	// git with status, log, diff, show, branch only.
	if (cmd === "git") {
		const sub = parts[1]?.toLowerCase();
		if (!["status", "log", "diff", "show", "branch"].includes(sub ?? "")) {
			return false;
		}
		// External diff drivers run commands.
		if (/--ext-diff\b|--textconv\b/i.test(trimmed)) return false;
		// git branch with a positional argument creates or deletes a branch.
		if (
			sub === "branch" &&
			parts.slice(2).some((arg) => !arg.startsWith("-"))
		) {
			return false;
		}
		return true;
	}
	return false;
}

/**
 * Closes the SQLite handle on dispose and refuses later writes, so a late
 * shutdown task cannot reopen the database file in a deleted folder.
 */
class CrownSessionStore extends SqliteSessionStore {
	private closed = false;

	override close(): void {
		this.closed = true;
		super.close();
	}

	override getRawDb() {
		if (this.closed) {
			throw new Error("The session store is closed.");
		}
		return super.getRawDb();
	}
}

class CrownEngineImpl implements CrownEngine {
	private corePromise: Promise<ClineCore> | null = null;
	private sessionStore: CrownSessionStore | null = null;
	private disposed = false;
	private readonly settings = new ProviderSettingsManager();
	private messageCounter = 0;
	private toolCounter = 0;
	private readonly currentMessageIds = new Map<string, string>();
	private readonly activeSends = new Map<string, ActiveSend>();
	private readonly liveSessions = new Map<string, LiveSessionModel>();
	private readonly modelNames = new Map<string, Map<string, string>>();
	private readonly pendingApprovals = new Map<string, PendingApproval>();
	private readonly pendingQuestions = new Map<string, PendingQuestion>();
	private readonly pendingAborts = new Set<Promise<void>>();
	private readonly inFlightRuns = new Set<Promise<unknown>>();
	private readonly latestPlans = new Map<
		string,
		{ planId: string; plan: ProposedPlan }
	>();
	private approvalCounter = 0;
	private questionCounter = 0;
	private planCounter = 0;

	constructor(private readonly options: CrownEngineOptions) {}

	private async getCore(): Promise<ClineCore> {
		if (!this.corePromise) {
			// Crown owns the session store so dispose() can close its SQLite handle.
			const store = new CrownSessionStore();
			this.sessionStore = store;
			this.corePromise = ClineCore.create({
				backendMode: "local",
				clientName: "crown-desktop",
				sessionService: new CoreSessionService(store),
				toolPolicies: CONNOR_TOOL_POLICIES,
				capabilities: {
					requestToolApproval: (request) => this.requestToolApproval(request),
					toolExecutors: {
						askQuestion: (question, options, context) =>
							this.askQuestion(question, options, context.sessionId),
					},
				},
				...(this.options.fetchImpl ? { fetch: this.options.fetchImpl } : {}),
			}).then((core) => {
				core.subscribe((event) => this.handleCoreEvent(event));
				return core;
			});
		}
		return await this.corePromise;
	}

	/** Writes an engine error to the terminal. Keys are always redacted. */
	private logError(context: string, error: unknown): void {
		const text =
			error instanceof Error
				? errorMessage(error)
				: typeof error === "string"
					? error
					: errorMessage(error);
		console.error(`[engine] ${context}: ${redactSecrets(text)}`);
	}

	private emptyResponseMessage(sessionId: string): string {
		const model =
			this.activeSends.get(sessionId)?.modelId ??
			this.liveSessions.get(sessionId)?.modelId;
		return model
			? `${model} returned an empty response`
			: "The model returned an empty response";
	}

	/** Emits one phase change. Repeated deltas keep the same phase. */
	private emitPhase(
		sessionId: string,
		phase: TurnPhase,
		extras: { toolName?: string } = {},
	): void {
		const active = this.activeSends.get(sessionId);
		if (
			active &&
			active.lastPhase === phase &&
			active.lastPhaseTool === extras.toolName
		) {
			return;
		}
		if (active) {
			active.lastPhase = phase;
			active.lastPhaseTool = extras.toolName;
		}
		const live = this.liveSessions.get(sessionId);
		const modelId = active?.modelId ?? live?.modelId;
		const modelName = active?.modelName;
		// Log only the model and the phase, never prompt or response text.
		console.log(`[engine] phase=${phase} model=${modelId ?? "unknown"}`);
		this.options.onEvent("turnPhase", {
			sessionId,
			phase,
			...(modelId ? { modelId } : {}),
			...(modelName ? { modelName } : {}),
			...(extras.toolName ? { toolName: extras.toolName } : {}),
		});
	}

	private handleCoreEvent(event: CoreSessionEvent): void {
		if (event.type !== "agent_event") {
			return;
		}
		const payload = event.payload as unknown as Record<string, unknown>;
		const sessionId = payload.sessionId;
		const agentEvent = payload.event as Record<string, unknown> | undefined;
		if (typeof sessionId !== "string" || !agentEvent) {
			return;
		}
		const type = agentEvent.type;
		if (type === "content_start") {
			const contentType = agentEvent.contentType;
			if (contentType === "reasoning") {
				this.emitPhase(sessionId, "thinking");
				return;
			}
			if (contentType === "text" && typeof agentEvent.text === "string") {
				if (agentEvent.text.length > 0) {
					const active = this.activeSends.get(sessionId);
					if (active) active.visibleOutput = true;
					this.emitPhase(sessionId, "writing");
				}
				const messageId =
					this.currentMessageIds.get(sessionId) ??
					`msg-${++this.messageCounter}`;
				this.options.onEvent("textDelta", {
					sessionId,
					messageId,
					text: agentEvent.text,
				});
				return;
			}
			if (contentType === "tool") {
				const toolName =
					typeof agentEvent.toolName === "string" && agentEvent.toolName
						? agentEvent.toolName
						: undefined;
				if (!toolName) {
					return;
				}
				const callId =
					typeof agentEvent.toolCallId === "string" && agentEvent.toolCallId
						? agentEvent.toolCallId
						: `tool-${++this.toolCounter}`;
				const active = this.activeSends.get(sessionId);
				if (active) active.visibleOutput = true;
				this.emitPhase(sessionId, "tool", { toolName });
				this.options.onEvent("toolStarted", {
					sessionId,
					callId,
					toolName,
					input: agentEvent.input ?? null,
				});
				return;
			}
		}
		if (type === "content_end" && agentEvent.contentType === "tool") {
			const toolName =
				typeof agentEvent.toolName === "string" && agentEvent.toolName
					? agentEvent.toolName
					: undefined;
			if (!toolName) {
				return;
			}
			const callId =
				typeof agentEvent.toolCallId === "string" && agentEvent.toolCallId
					? agentEvent.toolCallId
					: `tool-${++this.toolCounter}`;
			const errorText =
				typeof agentEvent.error === "string" && agentEvent.error
					? agentEvent.error
					: undefined;
			this.options.onEvent("toolFinished", {
				sessionId,
				callId,
				toolName,
				result: errorText ?? agentEvent.output ?? null,
				isError: Boolean(errorText),
			});
			this.emitPhase(sessionId, "thinking");
			return;
		}
		if (type === "error") {
			const activeSend = this.activeSends.get(sessionId);
			if (activeSend?.silenced) {
				return;
			}
			if (activeSend) {
				activeSend.hadError = true;
			}
			const error = agentEvent.error as { message?: unknown } | undefined;
			const raw =
				typeof error?.message === "string" && error.message.trim()
					? error.message
					: typeof agentEvent.error === "string" && agentEvent.error.trim()
						? agentEvent.error
						: "Connor hit an error during the turn.";
			const message = /empty response/i.test(raw)
				? this.emptyResponseMessage(sessionId)
				: redactSecrets(raw);
			this.logError(`turn error (session ${sessionId})`, message);
			this.emitPhase(sessionId, "error");
			this.options.onEvent("error", {
				sessionId,
				message,
			});
		}
	}

	/**
	 * Builds the submit_plan tool. It only exists in Plan mode, proposes a plan,
	 * and ends the turn. It writes nothing to disk.
	 */
	private createSubmitPlanTool(): AgentTool {
		return createTool({
			name: "submit_plan",
			description: SUBMIT_PLAN_TOOL_DESCRIPTION,
			inputSchema: zodToJsonSchema(submitPlanInputSchema),
			timeoutMs: 5000,
			retryable: false,
			maxRetries: 0,
			lifecycle: { completesRun: true },
			execute: async (input: unknown, context) => {
				const parsed = submitPlanInputSchema.safeParse(input);
				if (!parsed.success) {
					const details = parsed.error.issues
						.map(
							(issue) => `${issue.path.join(".") || "input"}: ${issue.message}`,
						)
						.join("; ");
					throw new Error(`Invalid submit_plan input. ${details}`);
				}
				const sessionId =
					context.sessionId?.trim() ||
					(this.activeSends.size === 1
						? [...this.activeSends.keys()][0]
						: undefined);
				if (!sessionId) {
					throw new Error("Could not find the session that sent this plan.");
				}
				const planId = `plan-${++this.planCounter}`;
				const plan: ProposedPlan = parsed.data;
				// A new plan replaces any earlier unreviewed plan for this session.
				this.latestPlans.set(sessionId, { planId, plan });
				this.options.onEvent("planProposed", {
					sessionId,
					planId,
					plan,
				});
				return "Plan submitted for user review. The turn ends now. Wait for the user to review the plan.";
			},
		});
	}

	private defaultSelection(): ModelSelection {
		for (const provider of CROWN_PROVIDERS) {
			if (this.settings.getProviderSettings(provider.id)?.apiKey?.trim()) {
				return { providerId: provider.id, modelId: "" };
			}
		}
		throw new Error("Add an API key in Settings to start.");
	}

	private async defaultModelId(providerId: ProviderId): Promise<string> {
		const [info, models] = await Promise.all([
			getProvider(providerId),
			getModelsForProvider(providerId, { filter: "chat" }),
		]);
		const modelIds = Object.values(models).map((model) => model.id);
		const modelId = pickDefaultModelId(
			providerId,
			info?.defaultModelId ?? "",
			modelIds,
		);
		if (!modelId) {
			throw new Error(`No models found for ${providerLabel(providerId)}.`);
		}
		return modelId;
	}

	async openProject(path: string): Promise<OpenedProject> {
		const target = resolve(path);
		try {
			const info = await stat(target);
			if (!info.isDirectory()) {
				throw new Error("That path is not a folder.");
			}
		} catch (error) {
			const code = (error as { code?: string }).code;
			if (code === "ENOENT") {
				throw new Error(
					"That folder no longer exists. It may have moved or been deleted.",
				);
			}
			throw error;
		}
		const sessions = await this.listSessions(target);
		return { projectPath: target, sessions };
	}

	async listSessions(projectPath: string): Promise<ProjectSession[]> {
		const core = await this.getCore();
		const target = resolve(projectPath);
		const rows = await core.list(200);
		const sessions: ProjectSession[] = [];
		for (const row of rows) {
			const roots = [row.workspaceRoot, row.cwd]
				.filter((value): value is string => Boolean(value))
				.map((value) => resolve(value));
			if (!roots.includes(target)) {
				continue;
			}
			const title =
				typeof row.metadata?.title === "string" &&
				row.metadata.title.trim().length > 0
					? row.metadata.title.trim()
					: "New task";
			sessions.push({
				sessionId: row.sessionId,
				title,
				updatedAt: row.updatedAt || row.startedAt,
				startedAt: row.startedAt,
			});
		}
		return sessions;
	}

	private knownProviderId(providerId: string): ProviderId {
		const known = CROWN_PROVIDERS.find((item) => item.id === providerId);
		if (!known) {
			throw new Error(`Unknown provider: ${providerId}`);
		}
		return known.id;
	}

	/** Model display name from the catalog. Falls back to the model id. */
	private async modelName(
		providerId: ProviderId,
		modelId: string,
	): Promise<string> {
		let names = this.modelNames.get(providerId);
		if (!names) {
			names = new Map();
			try {
				const models = await getModelsForProvider(providerId, {
					filter: "chat",
				});
				for (const model of Object.values(models)) {
					names.set(model.id, model.name ?? model.id);
				}
			} catch {
				// Fall back to the model id.
			}
			this.modelNames.set(providerId, names);
		}
		return names.get(modelId) ?? modelId;
	}

	async readMessages(sessionId: string): Promise<ChatMessage[]> {
		const core = await this.getCore();
		const raw = await core.readMessages(sessionId);
		const messages = toChatMessages(sessionId, raw);
		await Promise.all(
			messages.map(async (message) => {
				if (message.model) {
					message.model.modelName = await this.modelName(
						message.model.providerId,
						message.model.modelId,
					);
				}
			}),
		);
		return messages;
	}

	async startSession(input: {
		projectPath: string;
		providerId?: string;
		modelId?: string;
		thinkingLevel?: ThinkingLevel;
		mode?: SessionMode;
	}): Promise<{ sessionId: string }> {
		const providerId = this.knownProviderId(
			input.providerId ?? this.defaultSelection().providerId,
		);
		const stored = this.settings.getProviderSettings(providerId);
		if (!stored?.apiKey?.trim()) {
			throw new Error(
				`Add an ${providerLabel(providerId)} API key in Settings to start.`,
			);
		}
		const modelId = input.modelId ?? (await this.defaultModelId(providerId));
		const thinkingLevel = resolveThinkingLevel(
			providerId,
			modelId,
			input.thinkingLevel,
		);
		const mode = input.mode ?? DEFAULT_MODE;
		const core = await this.getCore();
		const projectPath = resolve(input.projectPath);
		const result = await core.start({
			source: "desktop",
			interactive: true,
			config: {
				providerId,
				modelId,
				...(thinkingLevel ? { reasoningEffort: thinkingLevel } : {}),
				cwd: projectPath,
				workspaceRoot: projectPath,
				mode,
				// Crown extends the engine's standard prompt with Connor's identity.
				systemPrompt: buildConnorSystemPrompt(projectPath, mode),
				enableTools: true,
				enableSpawnAgent: false,
				enableAgentTeams: false,
				extraTools: mode === "plan" ? [this.createSubmitPlanTool()] : [],
			},
		});
		this.liveSessions.set(result.sessionId, {
			providerId,
			modelId,
			...(thinkingLevel ? { thinkingLevel } : {}),
			mode,
			projectPath,
			autoApprove: false,
		});
		return { sessionId: result.sessionId };
	}

	private async requestToolApproval(
		request: ToolApprovalRequest,
	): Promise<ToolApprovalResult> {
		const requestId = `approval-${++this.approvalCounter}`;
		const live = this.liveSessions.get(request.sessionId);
		if (
			live?.mode === "act" &&
			live.autoApprove &&
			(request.toolName === "editor" || request.toolName === "apply_patch") &&
			(await allTargetsInsideProject(
				live.projectPath,
				request.toolName,
				request.input,
			))
		) {
			return { approved: true };
		}
		if (live?.mode === "plan" && request.toolName === "run_commands") {
			const input = request.input as { commands?: string[] } | null;
			const commands = Array.isArray(input?.commands) ? input.commands : [];
			const disallowed = commands.some((cmd) => !planModeCommandAllowed(cmd));
			if (disallowed) {
				return Promise.resolve({
					approved: false,
					reason: "Plan mode is read-only. Put this in your plan instead.",
				});
			}
		}
		const active = this.activeSends.get(request.sessionId);
		if (active) active.visibleOutput = true;
		this.emitPhase(request.sessionId, "waiting_approval", {
			toolName: request.toolName,
		});
		return new Promise<ToolApprovalResult>((resolve) => {
			this.pendingApprovals.set(requestId, {
				sessionId: request.sessionId,
				resolve,
			});
			this.options.onEvent("approvalNeeded", {
				sessionId: request.sessionId,
				requestId,
				toolName: request.toolName,
				input: request.input ?? null,
			});
		});
	}

	approve(sessionId: string, requestId: string): void {
		this.resolveApproval(sessionId, requestId, { approved: true });
	}

	async planDecision(
		planId: string,
		decision: PlanDecision,
		comment?: string,
	): Promise<PlanDecisionResult> {
		const sessionId = [...this.latestPlans.entries()].find(
			([, entry]) => entry.planId === planId,
		)?.[0];
		if (!sessionId) {
			return { accepted: false };
		}
		// A plan can be decided exactly once. Remove it before any await starts.
		this.latestPlans.delete(sessionId);
		const message =
			decision === "reject"
				? rejectedPlanMessage(comment)
				: approvedPlanMessage(decision === "approve" ? comment : undefined);
		setTimeout(() => {
			void (async () => {
				try {
					if (decision !== "reject") {
						await this.setMode(sessionId, "act");
						if (decision === "approve_auto") {
							const live = this.liveSessions.get(sessionId);
							if (live) {
								this.liveSessions.set(sessionId, {
									...live,
									autoApprove: true,
								});
							}
						}
					}
					await this.send(sessionId, message);
				} catch (error) {
					const text = redactSecrets(errorMessage(error));
					this.logError(`plan decision failed (session ${sessionId})`, text);
					this.options.onEvent("error", { sessionId, message: text });
					this.options.onEvent("turnFinished", {
						sessionId,
						stopReason: "error",
					});
				}
			})();
		}, 0);
		return { accepted: true, decision, message };
	}

	reject(sessionId: string, requestId: string): void {
		this.resolveApproval(sessionId, requestId, {
			approved: false,
			reason: USER_REJECTED_TOOL_REASON,
		});
	}

	private resolveApproval(
		sessionId: string,
		requestId: string,
		result: ToolApprovalResult,
	): void {
		const pending = this.pendingApprovals.get(requestId);
		if (!pending || pending.sessionId !== sessionId) {
			return;
		}
		this.pendingApprovals.delete(requestId);
		pending.resolve(result);
	}

	/** Rejects waiting approvals, so an unanswered tool never runs. */
	private rejectApprovalsForSession(sessionId: string): void {
		for (const [requestId, pending] of [...this.pendingApprovals]) {
			if (pending.sessionId !== sessionId) {
				continue;
			}
			this.pendingApprovals.delete(requestId);
			pending.resolve({ approved: false, reason: USER_REJECTED_TOOL_REASON });
		}
		for (const [requestId, pending] of [...this.pendingQuestions]) {
			if (pending.sessionId !== sessionId) {
				continue;
			}
			this.pendingQuestions.delete(requestId);
			pending.resolve("");
		}
	}

	cancelPendingApprovals(): void {
		// Closing the window or losing the renderer rejects any waiting plan.
		this.latestPlans.clear();
		for (const [requestId, pending] of [...this.pendingApprovals]) {
			this.pendingApprovals.delete(requestId);
			pending.resolve({ approved: false, reason: USER_REJECTED_TOOL_REASON });
		}
		for (const [requestId, pending] of [...this.pendingQuestions]) {
			this.pendingQuestions.delete(requestId);
			pending.resolve("");
		}
	}

	private askQuestion(
		question: string,
		options: string[],
		sessionId?: string,
	): Promise<string> {
		const requestId = `question-${++this.questionCounter}`;
		const ownerSessionId = sessionId ?? "";
		const active = this.activeSends.get(ownerSessionId);
		if (active) active.visibleOutput = true;
		this.emitPhase(ownerSessionId, "waiting_approval");
		return new Promise<string>((resolve) => {
			this.pendingQuestions.set(requestId, {
				sessionId: ownerSessionId,
				resolve,
			});
			this.options.onEvent("questionAsked", {
				sessionId: ownerSessionId,
				requestId,
				question,
				options,
			});
		});
	}

	answerQuestion(sessionId: string, requestId: string, answer: string): void {
		const pending = this.pendingQuestions.get(requestId);
		if (!pending || pending.sessionId !== sessionId) {
			return;
		}
		this.pendingQuestions.delete(requestId);
		pending.resolve(answer);
	}

	/** The user switches modes. Connor has no tool that calls this. */
	async setMode(sessionId: string, mode: SessionMode): Promise<void> {
		if (mode !== "plan" && mode !== "act") {
			throw new Error("Unknown mode.");
		}
		if (this.activeSends.has(sessionId)) {
			throw new Error(
				"Connor is still working. Wait for the turn to finish before switching modes.",
			);
		}
		const current = this.liveSessions.get(sessionId);
		if (current?.mode === mode) {
			if (mode === "act" && current.autoApprove) {
				this.liveSessions.set(sessionId, { ...current, autoApprove: false });
			}
			return;
		}
		// A session that is not live yet starts in Plan mode, so there is
		// nothing to rebuild for that switch.
		if (!current && mode === DEFAULT_MODE) {
			return;
		}
		const target = await this.targetModel(sessionId);
		const stored = this.settings.getProviderSettings(target.providerId);
		if (!stored?.apiKey?.trim()) {
			throw new Error(
				`Add an ${providerLabel(target.providerId)} API key in Settings to start.`,
			);
		}
		const core = await this.getCore();
		const initialMessages = current
			? await core
					.readLiveMessages(sessionId)
					.catch(() => [] as StoredMessage[])
			: await core.readMessages(sessionId).catch(() => [] as StoredMessage[]);
		const record = await core.get(sessionId);
		const projectPath = (record?.workspaceRoot || record?.cwd || "").trim();
		if (!projectPath) {
			throw new Error(
				"Crown could not find the project folder for this session.",
			);
		}
		const targetPath = resolve(projectPath);
		if (current) {
			try {
				await core.stop(sessionId);
			} catch (error) {
				this.logError(`stop before mode switch failed (${sessionId})`, error);
			}
		}
		await core.start({
			source: "desktop",
			interactive: true,
			config: {
				sessionId,
				providerId: target.providerId,
				modelId: target.modelId,
				...(target.thinkingLevel
					? { reasoningEffort: target.thinkingLevel }
					: {}),
				cwd: targetPath,
				workspaceRoot: targetPath,
				mode,
				systemPrompt: buildConnorSystemPrompt(targetPath, mode),
				enableTools: true,
				enableSpawnAgent: false,
				enableAgentTeams: false,
				extraTools: mode === "plan" ? [this.createSubmitPlanTool()] : [],
			},
			...(initialMessages.length > 0 ? { initialMessages } : {}),
		});
		this.liveSessions.set(sessionId, {
			providerId: target.providerId,
			modelId: target.modelId,
			...(target.thinkingLevel ? { thinkingLevel: target.thinkingLevel } : {}),
			mode,
			projectPath: targetPath,
			autoApprove: false,
		});
	}

	/** The provider and model the next message in this session must use. */
	private async targetModel(
		sessionId: string,
		selection?: ModelSelection,
	): Promise<SessionModel> {
		if (selection) {
			const providerId = this.knownProviderId(selection.providerId);
			const thinkingLevel = resolveThinkingLevel(
				providerId,
				selection.modelId,
				selection.thinkingLevel,
			);
			return {
				providerId,
				modelId: selection.modelId,
				...(thinkingLevel ? { thinkingLevel } : {}),
			};
		}
		const live = this.liveSessions.get(sessionId);
		if (live) {
			return live;
		}
		const core = await this.getCore();
		const record = await core.get(sessionId);
		const recordProvider = record?.provider
			? CROWN_PROVIDERS.find((item) => item.id === record.provider)
			: undefined;
		if (
			recordProvider &&
			this.settings.getProviderSettings(recordProvider.id)?.apiKey?.trim()
		) {
			const modelId =
				record?.model?.trim() || (await this.defaultModelId(recordProvider.id));
			const thinkingLevel = resolveThinkingLevel(recordProvider.id, modelId);
			return {
				providerId: recordProvider.id,
				modelId,
				...(thinkingLevel ? { thinkingLevel } : {}),
			};
		}
		const providerId = this.defaultSelection().providerId;
		const modelId = await this.defaultModelId(providerId);
		const thinkingLevel = resolveThinkingLevel(providerId, modelId);
		return {
			providerId,
			modelId,
			...(thinkingLevel ? { thinkingLevel } : {}),
		};
	}

	/**
	 * Makes the engine session use the requested provider and model. A live
	 * session is rebuilt with its saved history, like the CLI does on a model
	 * change, so the new provider key, endpoint and model all apply. A session
	 * loaded from disk is resumed with the new model. The session id is kept.
	 */
	private async ensureSessionModel(
		sessionId: string,
		target: SessionModel,
	): Promise<void> {
		const { providerId, modelId, thinkingLevel } = target;
		const stored = this.settings.getProviderSettings(providerId);
		if (!stored?.apiKey?.trim()) {
			throw new Error(
				`Add an ${providerLabel(providerId)} API key in Settings to start.`,
			);
		}
		const current = this.liveSessions.get(sessionId);
		if (
			current &&
			current.providerId === providerId &&
			current.modelId === modelId &&
			current.thinkingLevel === thinkingLevel
		) {
			return;
		}
		const core = await this.getCore();
		let initialMessages: StoredMessage[] = [];
		if (current) {
			initialMessages = await core
				.readLiveMessages(sessionId)
				.catch(() => [] as StoredMessage[]);
		} else {
			initialMessages = await core
				.readMessages(sessionId)
				.catch(() => [] as StoredMessage[]);
		}
		const record = await core.get(sessionId);
		const projectPath = (record?.workspaceRoot || record?.cwd || "").trim();
		if (!projectPath) {
			throw new Error(
				"Crown could not find the project folder for this session.",
			);
		}
		const targetPath = resolve(projectPath);
		const mode = current?.mode ?? DEFAULT_MODE;
		const autoApprove = current?.autoApprove ?? false;
		if (current) {
			try {
				await core.stop(sessionId);
			} catch (error) {
				this.logError(`stop before model switch failed (${sessionId})`, error);
			}
		}
		await core.start({
			source: "desktop",
			interactive: true,
			config: {
				sessionId,
				providerId,
				modelId,
				...(thinkingLevel ? { reasoningEffort: thinkingLevel } : {}),
				cwd: targetPath,
				workspaceRoot: targetPath,
				mode,
				// Crown extends the engine's standard prompt with Connor's identity.
				systemPrompt: buildConnorSystemPrompt(targetPath, mode),
				enableTools: true,
				enableSpawnAgent: false,
				enableAgentTeams: false,
				extraTools: mode === "plan" ? [this.createSubmitPlanTool()] : [],
			},
			...(initialMessages.length > 0 ? { initialMessages } : {}),
		});
		this.liveSessions.set(sessionId, {
			providerId,
			modelId,
			...(thinkingLevel ? { thinkingLevel } : {}),
			mode,
			projectPath: targetPath,
			autoApprove,
		});
	}

	async send(
		sessionId: string,
		text: string,
		selection?: ModelSelection,
	): Promise<void> {
		// A new message supersedes any plan that was waiting for review.
		this.latestPlans.delete(sessionId);
		const core = await this.getCore();
		const messageId = `msg-${++this.messageCounter}`;
		this.currentMessageIds.set(sessionId, messageId);

		let settleInterrupt: () => void = () => undefined;
		const interrupted = new Promise<"interrupted">((resolve) => {
			settleInterrupt = () => resolve("interrupted");
		});
		const active: ActiveSend = {
			aborted: false,
			silenced: false,
			hadError: false,
			visibleOutput: false,
			interrupt: settleInterrupt,
		};
		this.activeSends.set(sessionId, active);

		const timeoutMs =
			this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timedOut = new Promise<"timeout">((resolve) => {
			timer = setTimeout(() => {
				if (active.aborted) return;
				active.aborted = true;
				active.silenced = true;
				resolve("timeout");
			}, timeoutMs);
			timer.unref?.();
		});

		let failure: unknown = null;
		const run = (async (): Promise<"done"> => {
			try {
				if (active.aborted) {
					return "done";
				}
				const target = await this.targetModel(sessionId, selection);
				active.modelId = target.modelId;
				await this.ensureSessionModel(sessionId, target);
				if (active.aborted) {
					return "done";
				}
				const modelName = await this.modelName(
					target.providerId,
					target.modelId,
				);
				active.modelName = modelName;
				this.options.onEvent("turnStarted", {
					sessionId,
					providerId: target.providerId,
					providerLabel: providerLabel(target.providerId),
					modelId: target.modelId,
					modelName,
				});
				this.emitPhase(sessionId, "connecting");
				const session = await core.get(sessionId);
				const existingTitle = session?.metadata?.title;
				if (typeof existingTitle !== "string" || !existingTitle.trim()) {
					const title = text.trim().replace(/\s+/g, " ").slice(0, 60);
					if (title) {
						await core.update(sessionId, { title });
					}
				}
				await core.send({ sessionId, prompt: text });
			} catch (error) {
				failure = error;
			}
			return "done";
		})();
		this.inFlightRuns.add(run);
		void run.then(() => {
			this.inFlightRuns.delete(run);
		});

		const outcome = await Promise.race([run, interrupted, timedOut]);
		if (timer) clearTimeout(timer);

		try {
			if (outcome === "interrupted" || (outcome === "done" && active.aborted)) {
				this.options.onEvent("turnFinished", {
					sessionId,
					stopReason: "aborted",
				});
				return;
			}
			if (outcome === "timeout") {
				this.rejectApprovalsForSession(sessionId);
				this.logError(
					`request timeout (session ${sessionId}, ${timeoutMs} ms)`,
					TIMEOUT_MESSAGE,
				);
				this.emitPhase(sessionId, "error");
				this.options.onEvent("error", {
					sessionId,
					message: TIMEOUT_MESSAGE,
				});
				this.options.onEvent("turnFinished", {
					sessionId,
					stopReason: "timeout",
				});
				await this.abortCore(core, sessionId);
				return;
			}
			if (failure) {
				const raw = errorMessage(failure);
				const message = /empty response/i.test(raw)
					? this.emptyResponseMessage(sessionId)
					: redactSecrets(raw);
				this.logError(`turn failed (session ${sessionId})`, message);
				this.emitPhase(sessionId, "error");
				this.options.onEvent("error", {
					sessionId,
					message,
				});
				this.options.onEvent("turnFinished", {
					sessionId,
					stopReason: "error",
				});
				return;
			}
			if (!active.visibleOutput && !active.hadError) {
				const message = this.emptyResponseMessage(sessionId);
				this.logError(`turn failed (session ${sessionId})`, message);
				this.emitPhase(sessionId, "error");
				this.options.onEvent("error", { sessionId, message });
				this.options.onEvent("turnFinished", {
					sessionId,
					stopReason: "error",
				});
				return;
			}
			if (!active.hadError) {
				this.emitPhase(sessionId, "done");
			}
			this.options.onEvent("turnFinished", {
				sessionId,
				...(active.hadError ? { stopReason: "error" } : {}),
			});
		} finally {
			this.currentMessageIds.delete(sessionId);
			if (this.activeSends.get(sessionId) === active) {
				this.activeSends.delete(sessionId);
			}
		}
	}

	private async abortCore(core: ClineCore, sessionId: string): Promise<void> {
		const aborting = core.abort(sessionId).catch((error: unknown) => {
			this.logError(`abort failed (session ${sessionId})`, error);
		});
		this.pendingAborts.add(aborting);
		try {
			await aborting;
		} finally {
			this.pendingAborts.delete(aborting);
		}
	}

	async abort(sessionId: string): Promise<void> {
		// Switching away while a plan waits rejects that plan and runs nothing.
		this.latestPlans.delete(sessionId);
		this.rejectApprovalsForSession(sessionId);
		const active = this.activeSends.get(sessionId);
		if (active) {
			active.aborted = true;
			active.silenced = true;
			active.interrupt();
		}
		const core = await this.getCore();
		await this.abortCore(core, sessionId);
	}

	async dispose(): Promise<void> {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		// Any approval still waiting is a reject, never an approve.
		this.cancelPendingApprovals();
		try {
			if (this.corePromise) {
				let core: ClineCore | null = null;
				try {
					core = await this.corePromise;
				} catch (error) {
					this.logError("engine shutdown failed", error);
				}
				if (core) {
					const activeCore = core;
					// Stop every running turn and wait for the aborts to finish.
					const activeSessionIds = [...this.activeSends.keys()];
					for (const active of this.activeSends.values()) {
						active.aborted = true;
						active.silenced = true;
						active.interrupt();
					}
					await Promise.allSettled(
						activeSessionIds.map((id) => this.abortCore(activeCore, id)),
					);
					await Promise.allSettled([...this.pendingAborts]);
					try {
						await core.dispose("crown_shutdown");
					} catch (error) {
						this.logError("engine shutdown failed", error);
					}
					// Let timed-out or stopped turns settle before the store closes.
					await Promise.allSettled([...this.inFlightRuns]);
				}
			}
		} finally {
			this.liveSessions.clear();
			const store = this.sessionStore;
			this.sessionStore = null;
			store?.close();
		}
	}
}

export function createCrownEngine(options: CrownEngineOptions): CrownEngine {
	return new CrownEngineImpl(options);
}
