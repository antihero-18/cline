// IPC channel names shared by main, preload and renderer.
export const SHELL_CHANNELS = {
	bootstrap: "crown:shell:bootstrap",
	setTheme: "crown:shell:set-theme",
	themeChanged: "crown:shell:theme-changed",
	openProjectDialog: "crown:shell:open-project-dialog",
	openRecentProject: "crown:shell:open-recent-project",
	providersList: "crown:shell:providers-list",
	providerSaveKey: "crown:shell:provider-save-key",
	providerRemoveKey: "crown:shell:provider-remove-key",
	modelsList: "crown:shell:models-list",
} as const;

// Engine messages. Requests are renderer -> main -> engine. Events are engine -> main -> renderer.
export const ENGINE_REQUEST_CHANNELS = {
	openProject: "crown:engine:open-project",
	listSessions: "crown:engine:list-sessions",
	readMessages: "crown:engine:read-messages",
	startSession: "crown:engine:start-session",
	send: "crown:engine:send",
	abort: "crown:engine:abort",
	setMode: "crown:engine:set-mode",
	setModel: "crown:engine:set-model",
	approve: "crown:engine:approve",
	reject: "crown:engine:reject",
	planDecision: "crown:engine:plan-decision",
	answerQuestion: "crown:engine:answer-question",
	githubSignIn: "crown:engine:github-sign-in",
	githubSignOut: "crown:engine:github-sign-out",
} as const;

export const ENGINE_EVENT_CHANNELS = {
	turnPhase: "crown:engine:event:turn-phase",
	turnStarted: "crown:engine:event:turn-started",
	textDelta: "crown:engine:event:text-delta",
	toolStarted: "crown:engine:event:tool-started",
	toolFinished: "crown:engine:event:tool-finished",
	approvalNeeded: "crown:engine:event:approval-needed",
	questionAsked: "crown:engine:event:question-asked",
	planProposed: "crown:engine:event:plan-proposed",
	error: "crown:engine:event:error",
	turnFinished: "crown:engine:event:turn-finished",
} as const;
