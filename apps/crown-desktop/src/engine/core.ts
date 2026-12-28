import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
	ClineCore,
	type CoreSessionEvent,
	ProviderSettingsManager,
} from "@cline/core";
import { getProvider } from "@cline/llms";
import type {
	ChatMessage,
	ModelSelection,
	OpenedProject,
	ProjectSession,
} from "../shared/api";
import type { EngineEventName } from "../shared/ipc";
import { CROWN_PROVIDERS, type ProviderId } from "../shared/providers";
import { toChatMessages } from "./transcript";

export type EngineEventSink = (name: EngineEventName, payload: unknown) => void;

export interface CrownEngine {
	openProject(path: string): Promise<OpenedProject>;
	listSessions(projectPath: string): Promise<ProjectSession[]>;
	readMessages(sessionId: string): Promise<ChatMessage[]>;
	startSession(input: {
		projectPath: string;
		providerId?: string;
		modelId?: string;
	}): Promise<{ sessionId: string }>;
	send(sessionId: string, text: string): Promise<void>;
	abort(sessionId: string): Promise<void>;
	dispose(): Promise<void>;
}

export interface CrownEngineOptions {
	onEvent: EngineEventSink;
	/** Test hook. Production uses the engine's default fetch. */
	fetchImpl?: typeof fetch;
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

function providerLabel(providerId: string): string {
	return CROWN_PROVIDERS.find((p) => p.id === providerId)?.label ?? providerId;
}

class CrownEngineImpl implements CrownEngine {
	private corePromise: Promise<ClineCore> | null = null;
	private readonly settings = new ProviderSettingsManager();
	private messageCounter = 0;
	private toolCounter = 0;
	private readonly currentMessageIds = new Map<string, string>();
	private readonly activeSends = new Map<string, { aborted: boolean }>();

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

	private redact(text: string): string {
		let next = text.replace(/sk-[A-Za-z0-9_-]{8,}/g, "[redacted]");
		for (const provider of CROWN_PROVIDERS) {
			const key = this.settings.getProviderSettings(provider.id)?.apiKey;
			if (key && key.trim().length >= 4) {
				next = next.split(key.trim()).join("[redacted]");
			}
		}
		return next;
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
			const error = agentEvent.error as { message?: unknown } | undefined;
			const message =
				typeof error?.message === "string" && error.message.trim()
					? error.message
					: "Connor hit an error during the turn.";
			this.options.onEvent("error", {
				sessionId,
				message: this.redact(message),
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
		const info = await getProvider(providerId);
		if (!info?.defaultModelId) {
			throw new Error(`No models found for ${providerLabel(providerId)}.`);
		}
		return info.defaultModelId;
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

	async readMessages(sessionId: string): Promise<ChatMessage[]> {
		const core = await this.getCore();
		const raw = await core.readMessages(sessionId);
		return toChatMessages(sessionId, raw);
	}

	async startSession(input: {
		projectPath: string;
		providerId?: string;
		modelId?: string;
	}): Promise<{ sessionId: string }> {
		const providerId = (input.providerId ??
			this.defaultSelection().providerId) as string;
		const label = providerLabel(providerId);
		const stored = this.settings.getProviderSettings(providerId);
		if (!stored?.apiKey?.trim()) {
			throw new Error(`Add an ${label} API key in Settings to start.`);
		}
		const modelId =
			input.modelId ?? (await this.defaultModelId(providerId as ProviderId));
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
				// An empty prompt lets the engine build its standard prompt.
				systemPrompt: "",
				enableTools: true,
				enableSpawnAgent: false,
				enableAgentTeams: false,
				disableMcpSettingsTools: true,
			},
		});
		return { sessionId: result.sessionId };
	}

	async send(sessionId: string, text: string): Promise<void> {
		const core = await this.getCore();
		const messageId = `msg-${++this.messageCounter}`;
		this.currentMessageIds.set(sessionId, messageId);
		const state = { aborted: false };
		this.activeSends.set(sessionId, state);
		try {
			const session = await core.get(sessionId);
			const existingTitle = session?.metadata?.title;
			if (typeof existingTitle !== "string" || !existingTitle.trim()) {
				const title = text.trim().replace(/\s+/g, " ").slice(0, 60);
				if (title) {
					await core.update(sessionId, { title });
				}
			}
			await core.send({ sessionId, prompt: text });
			this.options.onEvent("turnFinished", {
				sessionId,
				...(state.aborted ? { stopReason: "aborted" } : {}),
			});
		} catch (error) {
			if (state.aborted) {
				this.options.onEvent("turnFinished", {
					sessionId,
					stopReason: "aborted",
				});
			} else {
				this.options.onEvent("error", {
					sessionId,
					message: this.redact(errorMessage(error)),
				});
				this.options.onEvent("turnFinished", {
					sessionId,
					stopReason: "error",
				});
			}
		} finally {
			this.currentMessageIds.delete(sessionId);
			this.activeSends.delete(sessionId);
		}
	}

	async abort(sessionId: string): Promise<void> {
		const state = this.activeSends.get(sessionId);
		if (state) {
			state.aborted = true;
		}
		const core = await this.getCore();
		await core.abort(sessionId);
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
