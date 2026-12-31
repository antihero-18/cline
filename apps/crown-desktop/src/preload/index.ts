import { contextBridge, ipcRenderer } from "electron";
import type {
	BootstrapState,
	ChatMessage,
	CrownApi,
	EngineEvent,
	ModelSelection,
	OpenedProject,
	OpenProjectResult,
	PlanDecision,
	PlanDecisionResult,
	ProjectSession,
	ProviderKeyStatus,
	ProviderModels,
	SessionMode,
	ThemePreference,
	ThemeState,
} from "../shared/api";
import {
	ENGINE_EVENT_CHANNELS,
	ENGINE_REQUEST_CHANNELS,
	SHELL_CHANNELS,
} from "../shared/channels";

const EVENT_NAMES = Object.keys(ENGINE_EVENT_CHANNELS) as Array<
	keyof typeof ENGINE_EVENT_CHANNELS
>;

const api: CrownApi = {
	bootstrap: () =>
		ipcRenderer.invoke(SHELL_CHANNELS.bootstrap) as Promise<BootstrapState>,

	setTheme: (preference: ThemePreference) =>
		ipcRenderer.invoke(
			SHELL_CHANNELS.setTheme,
			preference,
		) as Promise<ThemeState>,

	onThemeChanged: (listener) => {
		const handler = (_event: Electron.IpcRendererEvent, theme: ThemeState) =>
			listener(theme);
		ipcRenderer.on(SHELL_CHANNELS.themeChanged, handler);
		return () => {
			ipcRenderer.removeListener(SHELL_CHANNELS.themeChanged, handler);
		};
	},

	openProjectDialog: () =>
		ipcRenderer.invoke(
			SHELL_CHANNELS.openProjectDialog,
		) as Promise<OpenProjectResult>,

	openRecentProject: (path: string) =>
		ipcRenderer.invoke(
			SHELL_CHANNELS.openRecentProject,
			path,
		) as Promise<OpenProjectResult>,

	listProviderKeys: () =>
		ipcRenderer.invoke(SHELL_CHANNELS.providersList) as Promise<
			ProviderKeyStatus[]
		>,

	saveProviderKey: (providerId, apiKey) =>
		ipcRenderer.invoke(SHELL_CHANNELS.providerSaveKey, {
			providerId,
			apiKey,
		}) as Promise<ProviderKeyStatus>,

	removeProviderKey: (providerId) =>
		ipcRenderer.invoke(SHELL_CHANNELS.providerRemoveKey, {
			providerId,
		}) as Promise<ProviderKeyStatus>,

	listModels: () =>
		ipcRenderer.invoke(SHELL_CHANNELS.modelsList) as Promise<ProviderModels[]>,

	openProject: (path: string) =>
		ipcRenderer.invoke(ENGINE_REQUEST_CHANNELS.openProject, {
			path,
		}) as Promise<OpenedProject>,

	listSessions: (projectPath: string) =>
		ipcRenderer.invoke(ENGINE_REQUEST_CHANNELS.listSessions, {
			projectPath,
		}) as Promise<ProjectSession[]>,

	readMessages: (sessionId: string) =>
		ipcRenderer.invoke(ENGINE_REQUEST_CHANNELS.readMessages, {
			sessionId,
		}) as Promise<ChatMessage[]>,

	startSession: (
		projectPath: string,
		model?: ModelSelection,
		mode?: SessionMode,
	) =>
		ipcRenderer.invoke(ENGINE_REQUEST_CHANNELS.startSession, {
			projectPath,
			...(model
				? {
						providerId: model.providerId,
						modelId: model.modelId,
						...(model.thinkingLevel
							? { thinkingLevel: model.thinkingLevel }
							: {}),
					}
				: {}),
			...(mode ? { mode } : {}),
		}) as Promise<{ sessionId: string }>,

	send: (sessionId: string, text: string, model?: ModelSelection) =>
		ipcRenderer.invoke(ENGINE_REQUEST_CHANNELS.send, {
			sessionId,
			text,
			...(model
				? {
						providerId: model.providerId,
						modelId: model.modelId,
						...(model.thinkingLevel
							? { thinkingLevel: model.thinkingLevel }
							: {}),
					}
				: {}),
		}) as Promise<void>,

	abort: (sessionId: string) =>
		ipcRenderer.invoke(ENGINE_REQUEST_CHANNELS.abort, {
			sessionId,
		}) as Promise<void>,

	setMode: (sessionId: string, mode: SessionMode) =>
		ipcRenderer.invoke(ENGINE_REQUEST_CHANNELS.setMode, {
			sessionId,
			mode,
		}) as Promise<void>,

	approve: (sessionId: string, requestId: string) =>
		ipcRenderer.invoke(ENGINE_REQUEST_CHANNELS.approve, {
			sessionId,
			requestId,
		}) as Promise<void>,

	reject: (sessionId: string, requestId: string) =>
		ipcRenderer.invoke(ENGINE_REQUEST_CHANNELS.reject, {
			sessionId,
			requestId,
		}) as Promise<void>,

	planDecision: (planId: string, decision: PlanDecision, comment?: string) =>
		ipcRenderer.invoke(ENGINE_REQUEST_CHANNELS.planDecision, {
			planId,
			decision,
			...(comment !== undefined ? { comment } : {}),
		}) as Promise<PlanDecisionResult>,

	answerQuestion: (sessionId: string, requestId: string, answer: string) =>
		ipcRenderer.invoke(ENGINE_REQUEST_CHANNELS.answerQuestion, {
			sessionId,
			requestId,
			answer,
		}) as Promise<void>,

	onEngineEvent: (listener) => {
		const handlers = EVENT_NAMES.map((name) => {
			const channel = ENGINE_EVENT_CHANNELS[name];
			const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
				listener({ type: name, ...(payload as object) } as EngineEvent);
			};
			ipcRenderer.on(channel, handler);
			return { channel, handler };
		});
		return () => {
			for (const { channel, handler } of handlers) {
				ipcRenderer.removeListener(channel, handler);
			}
		};
	},
};

contextBridge.exposeInMainWorld("crown", api);
