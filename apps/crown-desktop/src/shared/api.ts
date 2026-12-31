import type { ProviderId, ThinkingLevel } from "./providers";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export interface ThemeState {
	preference: ThemePreference;
	resolved: ResolvedTheme;
}

export interface RecentProject {
	path: string;
	name: string;
	lastOpenedAt: string;
}

export interface AppInfo {
	version: string;
}

export interface BootstrapState {
	appInfo: AppInfo;
	theme: ThemeState;
	recents: RecentProject[];
}

export interface OpenProjectResult {
	canceled: boolean;
	project?: RecentProject;
	recents: RecentProject[];
}

export interface ProviderKeyStatus {
	providerId: ProviderId;
	hasKey: boolean;
}

export interface ModelOption {
	id: string;
	name: string;
}

export interface ProviderModels {
	providerId: ProviderId;
	label: string;
	defaultModelId: string;
	models: ModelOption[];
}

export interface ProjectSession {
	sessionId: string;
	title: string;
	updatedAt: string;
	startedAt: string;
}

export interface OpenedProject {
	projectPath: string;
	sessions: ProjectSession[];
}

export interface ModelSelection {
	providerId: ProviderId;
	modelId: string;
	thinkingLevel?: ThinkingLevel;
}

export interface ChatToolActivity {
	callId: string;
	toolName: string;
	input: unknown;
	output?: unknown;
	status: "running" | "done" | "error";
	isError?: boolean;
}

export type SessionMode = "plan" | "act";

export interface ChatApproval {
	requestId: string;
	toolName: string;
	input: unknown;
	decision?: "approved" | "rejected";
}

export interface ChatQuestion {
	requestId: string;
	question: string;
	options?: string[];
	answer?: string;
}

export interface ProposedPlan {
	summary: string;
	steps: string[];
	files: string[];
	questions: string[];
	verification: string;
}

export type PlanDecision = "reject" | "approve" | "approve_auto";

export interface ChatPlanEntry {
	planId: string;
	plan: ProposedPlan;
	superseded: boolean;
	decision?: PlanDecision;
}

export interface PlanDecisionResult {
	accepted: boolean;
	decision?: PlanDecision;
	message?: string;
}

export interface ChatTurnModel {
	providerId: ProviderId;
	providerLabel: string;
	modelId: string;
	modelName: string;
}

export interface ChatMessage {
	id: string;
	role: "user" | "assistant";
	text: string;
	tools?: ChatToolActivity[];
	model?: ChatTurnModel;
	approvals?: ChatApproval[];
	questions?: ChatQuestion[];
	plans?: ChatPlanEntry[];
}

export type TurnPhase =
	| "connecting"
	| "thinking"
	| "writing"
	| "tool"
	| "waiting_approval"
	| "done"
	| "error";

export type EngineEvent =
	| {
			type: "turnPhase";
			sessionId: string;
			phase: TurnPhase;
			modelId?: string;
			modelName?: string;
			toolName?: string;
	  }
	| {
			type: "turnStarted";
			sessionId: string;
			providerId: ProviderId;
			providerLabel: string;
			modelId: string;
			modelName: string;
	  }
	| {
			type: "textDelta";
			sessionId: string;
			messageId: string;
			text: string;
	  }
	| {
			type: "toolStarted";
			sessionId: string;
			callId: string;
			toolName: string;
			input: unknown;
	  }
	| {
			type: "toolFinished";
			sessionId: string;
			callId: string;
			toolName: string;
			result: unknown;
			isError: boolean;
	  }
	| {
			type: "approvalNeeded";
			sessionId: string;
			requestId: string;
			toolName: string;
			input: unknown;
	  }
	| {
			type: "questionAsked";
			sessionId: string;
			requestId: string;
			question: string;
			options?: string[];
	  }
	| {
			type: "planProposed";
			sessionId: string;
			planId: string;
			plan: ProposedPlan;
	  }
	| {
			type: "error";
			sessionId?: string;
			message: string;
	  }
	| {
			type: "turnFinished";
			sessionId: string;
			stopReason?: string;
	  };

/** The only API the renderer can call. It never exposes Node, the file system or secrets. */
export interface CrownApi {
	bootstrap(): Promise<BootstrapState>;
	setTheme(preference: ThemePreference): Promise<ThemeState>;
	onThemeChanged(listener: (theme: ThemeState) => void): () => void;
	openProjectDialog(): Promise<OpenProjectResult>;
	openRecentProject(path: string): Promise<OpenProjectResult>;

	listProviderKeys(): Promise<ProviderKeyStatus[]>;
	saveProviderKey(
		providerId: ProviderId,
		apiKey: string,
	): Promise<ProviderKeyStatus>;
	removeProviderKey(providerId: ProviderId): Promise<ProviderKeyStatus>;
	listModels(): Promise<ProviderModels[]>;

	openProject(path: string): Promise<OpenedProject>;
	listSessions(projectPath: string): Promise<ProjectSession[]>;
	readMessages(sessionId: string): Promise<ChatMessage[]>;
	startSession(
		projectPath: string,
		model?: ModelSelection,
		mode?: SessionMode,
	): Promise<{ sessionId: string }>;
	send(sessionId: string, text: string, model?: ModelSelection): Promise<void>;
	abort(sessionId: string): Promise<void>;
	setMode(sessionId: string, mode: SessionMode): Promise<void>;
	approve(sessionId: string, requestId: string): Promise<void>;
	reject(sessionId: string, requestId: string): Promise<void>;
	planDecision(
		planId: string,
		decision: PlanDecision,
		comment?: string,
	): Promise<PlanDecisionResult>;
	answerQuestion(
		sessionId: string,
		requestId: string,
		answer: string,
	): Promise<void>;
	onEngineEvent(listener: (event: EngineEvent) => void): () => void;
}
