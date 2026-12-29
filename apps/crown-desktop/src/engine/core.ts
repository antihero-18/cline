import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
	ClineCore,
	type CoreSessionEvent,
	ProviderSettingsManager,
} from "@cline/core";
import { getModelsForProvider, getProvider } from "@cline/llms";
import type { MessageWithMetadata } from "@cline/shared";
import { buildClineSystemPrompt } from "@cline/shared";
import type {
	ChatMessage,
	ModelSelection,
	OpenedProject,
	ProjectSession,
} from "../shared/api";
import type { EngineEventName } from "../shared/ipc";
import {
	CROWN_PROVIDERS,
	type ProviderId,
	pickDefaultModelId,
} from "../shared/providers";
import { redactSecrets } from "./redact";
import { toChatMessages } from "./transcript";

export type EngineEventSink = (name: EngineEventName, payload: unknown) => void;

interface LiveSessionModel {
	providerId: ProviderId;
	modelId: string;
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
	}): Promise<{ sessionId: string }>;
	send(
		sessionId: string,
		text: string,
		selection?: ModelSelection,
	): Promise<void>;
	abort(sessionId: string): Promise<void>;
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

const CONNOR_IDENTITY_RULES = `# Identity

You are Connor, the coding agent inside Crown. You are not Cline and you do not call yourself Cline. You are calm and direct. You say what you are about to do before you do it. You admit mistakes. You never claim something worked without seeing the result. You use no hype and no emoji.

If asked what you run on, say that Crown is built on the open-source Cline engine.

Never call yourself Cline.`;
const TIMEOUT_MESSAGE =
	"The model did not answer in time, so the request was stopped. Try again.";

interface ActiveSend {
	aborted: boolean;
	silenced: boolean;
	hadError: boolean;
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

function buildConnorSystemPrompt(projectPath: string): string {
	const base = buildClineSystemPrompt({
		ide: "Terminal Shell",
		workspaceRoot: projectPath,
		mode: "act",
		providerId: "",
		platform: process.platform || "unknown",
		rules: CONNOR_IDENTITY_RULES,
	});
	// Replace the upstream identity line so the model does not read "You are Cline".
	return base.replace(/You are Cline/g, "You are Connor").trim();
}

function providerLabel(providerId: string): string {
	return CROWN_PROVIDERS.find((p) => p.id === providerId)?.label ?? providerId;
}

class CrownEngineImpl implements CrownEngine {
	private corePromise: Promise<ClineCore> | null = null;
	private readonly settings = new ProviderSettingsManager();
	private messageCounter = 0;
	private toolCounter = 0;
	private readonly currentMessageIds = new Map<string, string>();
	private readonly activeSends = new Map<string, ActiveSend>();
	private readonly liveSessions = new Map<string, LiveSessionModel>();
	private readonly modelNames = new Map<string, Map<string, string>>();

	constructor(private readonly options: CrownEngineOptions) {}

	private async getCore(): Promise<ClineCore> {
		if (!this.corePromise) {
			this.corePromise = ClineCore.create({
				backendMode: "local",
				clientName: "crown-desktop",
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
			if (contentType === "text" && typeof agentEvent.text === "string") {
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
			const message = redactSecrets(raw);
			this.logError(`turn error (session ${sessionId})`, message);
			this.options.onEvent("error", {
				sessionId,
				message,
			});
		}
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
		const core = await this.getCore();
		const projectPath = resolve(input.projectPath);
		const result = await core.start({
			source: "desktop",
			interactive: true,
			config: {
				providerId,
				modelId,
				cwd: projectPath,
				workspaceRoot: projectPath,
				mode: "act",
				// Crown extends the engine's standard prompt with Connor's identity.
				systemPrompt: buildConnorSystemPrompt(projectPath),
				enableTools: true,
				enableSpawnAgent: false,
				enableAgentTeams: false,
				disableMcpSettingsTools: true,
			},
		});
		this.liveSessions.set(result.sessionId, { providerId, modelId });
		return { sessionId: result.sessionId };
	}

	/** The provider and model the next message in this session must use. */
	private async targetModel(
		sessionId: string,
		selection?: ModelSelection,
	): Promise<LiveSessionModel> {
		if (selection) {
			return {
				providerId: this.knownProviderId(selection.providerId),
				modelId: selection.modelId,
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
			return {
				providerId: recordProvider.id,
				modelId:
					record?.model?.trim() ||
					(await this.defaultModelId(recordProvider.id)),
			};
		}
		const providerId = this.defaultSelection().providerId;
		return { providerId, modelId: await this.defaultModelId(providerId) };
	}

	/**
	 * Makes the engine session use the requested provider and model. A live
	 * session is rebuilt with its saved history, like the CLI does on a model
	 * change, so the new provider key, endpoint and model all apply. A session
	 * loaded from disk is resumed with the new model. The session id is kept.
	 */
	private async ensureSessionModel(
		sessionId: string,
		providerId: ProviderId,
		modelId: string,
	): Promise<void> {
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
			current.modelId === modelId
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
		const target = resolve(projectPath);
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
				cwd: target,
				workspaceRoot: target,
				mode: "act",
				// Crown extends the engine's standard prompt with Connor's identity.
				systemPrompt: buildConnorSystemPrompt(target),
				enableTools: true,
				enableSpawnAgent: false,
				enableAgentTeams: false,
				disableMcpSettingsTools: true,
			},
			...(initialMessages.length > 0 ? { initialMessages } : {}),
		});
		this.liveSessions.set(sessionId, { providerId, modelId });
	}

	async send(
		sessionId: string,
		text: string,
		selection?: ModelSelection,
	): Promise<void> {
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
			interrupt: settleInterrupt,
		};
		this.activeSends.set(sessionId, active);

		const timeoutMs =
			this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timedOut = new Promise<"timeout">((resolve) => {
			timer = setTimeout(() => {
				if (active.aborted) return;
				active.silenced = true;
				resolve("timeout");
			}, timeoutMs);
			timer.unref?.();
		});

		let failure: unknown = null;
		const run = (async (): Promise<"done"> => {
			try {
				const target = await this.targetModel(sessionId, selection);
				await this.ensureSessionModel(
					sessionId,
					target.providerId,
					target.modelId,
				);
				this.options.onEvent("turnStarted", {
					sessionId,
					providerId: target.providerId,
					providerLabel: providerLabel(target.providerId),
					modelId: target.modelId,
					modelName: await this.modelName(target.providerId, target.modelId),
				});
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
				this.logError(
					`request timeout (session ${sessionId}, ${timeoutMs} ms)`,
					TIMEOUT_MESSAGE,
				);
				this.options.onEvent("error", {
					sessionId,
					message: TIMEOUT_MESSAGE,
				});
				this.options.onEvent("turnFinished", {
					sessionId,
					stopReason: "timeout",
				});
				void core.abort(sessionId).catch((error: unknown) => {
					this.logError(`abort after timeout failed (${sessionId})`, error);
				});
				return;
			}
			if (failure) {
				const message = redactSecrets(errorMessage(failure));
				this.logError(`turn failed (session ${sessionId})`, message);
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

	async abort(sessionId: string): Promise<void> {
		const active = this.activeSends.get(sessionId);
		if (active) {
			active.aborted = true;
			active.silenced = true;
			active.interrupt();
		}
		const core = await this.getCore();
		try {
			await core.abort(sessionId);
		} catch (error) {
			this.logError(`abort failed (session ${sessionId})`, error);
		}
	}

	async dispose(): Promise<void> {
		if (!this.corePromise) {
			return;
		}
		try {
			const core = await this.corePromise;
			await core.dispose("crown_shutdown");
		} catch {
			// Already gone.
		}
	}
}

export function createCrownEngine(options: CrownEngineOptions): CrownEngine {
	return new CrownEngineImpl(options);
}
