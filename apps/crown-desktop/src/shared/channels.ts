// IPC channel names shared by main, preload and renderer.
export const SHELL_CHANNELS = {
	bootstrap: "crown:shell:bootstrap",
	setTheme: "crown:shell:set-theme",
	themeChanged: "crown:shell:theme-changed",
	openProjectDialog: "crown:shell:open-project-dialog",
	openRecentProject: "crown:shell:open-recent-project",
} as const;

// Engine messages for later phases. Names are fixed here so main, preload and renderer agree.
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
	answerQuestion: "crown:engine:answer-question",
	githubSignIn: "crown:engine:github-sign-in",
	githubSignOut: "crown:engine:github-sign-out",
} as const;

export const ENGINE_EVENT_CHANNELS = {
	textDelta: "crown:engine:event:text-delta",
	toolStarted: "crown:engine:event:tool-started",
	toolFinished: "crown:engine:event:tool-finished",
	approvalNeeded: "crown:engine:event:approval-needed",
	questionAsked: "crown:engine:event:question-asked",
	error: "crown:engine:event:error",
	turnFinished: "crown:engine:event:turn-finished",
} as const;
