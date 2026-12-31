import { z } from "zod";
import type { ProposedPlan, ResolvedTheme, ThemePreference } from "./api";
import { CROWN_PROVIDER_IDS } from "./providers";

export const thinkingLevelSchema = z.enum(["low", "medium", "high"]);

export const themePreferenceSchema = z.enum(["system", "light", "dark"]);
export const resolvedThemeSchema = z.enum(["light", "dark"]);
export const projectPathSchema = z.string().min(1).max(4096);
export const sessionIdSchema = z.string().min(1).max(128);
export const messageIdSchema = z.string().min(1).max(128);
export const providerIdSchema = z.enum(
	CROWN_PROVIDER_IDS as [string, ...string[]],
);
export const apiKeySchema = z
	.string()
	.min(1)
	.max(4096)
	.refine((value) => value.trim().length > 0, "API key is empty");
export const modelSelectionSchema = z.strictObject({
	providerId: providerIdSchema,
	modelId: z.string().min(1).max(256),
	thinkingLevel: thinkingLevelSchema.optional(),
});

// Plan proposal input and event. Limits stop a runaway model from flooding the UI.
export const submitPlanInputSchema = z.strictObject({
	summary: z.string().trim().min(1).max(1_000),
	steps: z.array(z.string().trim().min(1).max(1_000)).min(1).max(50),
	files: z.array(z.string().trim().min(1).max(1_024)).max(100),
	questions: z.array(z.string().trim().min(1).max(1_000)).max(20),
	verification: z.string().trim().min(1).max(2_000),
});
export const planIdSchema = z.string().min(1).max(128);
export const planDecisionSchema = z.strictObject({
	planId: planIdSchema,
	decision: z.enum(["reject", "approve", "approve_auto"]),
	comment: z.string().max(2_000).optional(),
});

export const saveProviderKeySchema = z.strictObject({
	providerId: providerIdSchema,
	apiKey: apiKeySchema,
});
export const providerIdPayloadSchema = z.strictObject({
	providerId: providerIdSchema,
});

export const createSessionPayloadSchema = z.strictObject({
	projectPath: projectPathSchema,
	providerId: providerIdSchema.optional(),
	modelId: z.string().min(1).max(256).optional(),
	thinkingLevel: thinkingLevelSchema.optional(),
	mode: z.enum(["plan", "act"]).optional(),
});
export const sendPayloadSchema = z
	.strictObject({
		sessionId: sessionIdSchema,
		text: z.string().min(1).max(200_000),
		providerId: providerIdSchema.optional(),
		modelId: z.string().min(1).max(256).optional(),
		thinkingLevel: thinkingLevelSchema.optional(),
	})
	.refine(
		(value) =>
			(value.providerId === undefined) === (value.modelId === undefined),
		{ message: "Model selection is incomplete." },
	)
	.refine(
		(value) =>
			value.thinkingLevel === undefined ||
			(value.providerId !== undefined && value.modelId !== undefined),
		{ message: "Thinking level needs a model selection." },
	);

export type { ThemePreference, ResolvedTheme };

// Engine request payloads. They are parsed on the receiving side in main and again in the engine.
export const engineRequestSchemas = {
	openProject: z.strictObject({ path: projectPathSchema }),
	listSessions: z.strictObject({ projectPath: projectPathSchema }),
	readMessages: z.strictObject({ sessionId: sessionIdSchema }),
	startSession: createSessionPayloadSchema,
	send: sendPayloadSchema,
	abort: z.strictObject({ sessionId: sessionIdSchema }),
	setMode: z.strictObject({
		sessionId: sessionIdSchema,
		mode: z.enum(["plan", "act"]),
	}),
	setModel: z.strictObject({
		sessionId: sessionIdSchema,
		providerId: z.string().min(1).max(64),
		modelId: z.string().min(1).max(256),
	}),
	approve: z.strictObject({
		sessionId: sessionIdSchema,
		requestId: z.string().min(1).max(128),
	}),
	reject: z.strictObject({
		sessionId: sessionIdSchema,
		requestId: z.string().min(1).max(128),
	}),
	planDecision: planDecisionSchema,
	answerQuestion: z.strictObject({
		sessionId: sessionIdSchema,
		requestId: z.string().min(1).max(128),
		answer: z.string().min(1).max(20_000),
	}),
	githubSignIn: z.strictObject({}),
	githubSignOut: z.strictObject({}),
} as const;

export type EngineRequestMethod = keyof typeof engineRequestSchemas;

// Engine events sent from main to the renderer.
export const engineEventSchemas = {
	turnPhase: z.strictObject({
		sessionId: sessionIdSchema,
		phase: z.enum([
			"connecting",
			"thinking",
			"writing",
			"tool",
			"waiting_approval",
			"done",
			"error",
		]),
		modelId: z.string().min(1).max(256).optional(),
		modelName: z.string().min(1).max(256).optional(),
		toolName: z.string().min(1).max(128).optional(),
	}),
	turnStarted: z.strictObject({
		sessionId: sessionIdSchema,
		providerId: providerIdSchema,
		providerLabel: z.string().min(1).max(128),
		modelId: z.string().min(1).max(256),
		modelName: z.string().min(1).max(256),
	}),
	textDelta: z.strictObject({
		sessionId: sessionIdSchema,
		messageId: messageIdSchema,
		text: z.string(),
	}),
	toolStarted: z.strictObject({
		sessionId: sessionIdSchema,
		callId: z.string().min(1).max(128),
		toolName: z.string().min(1).max(128),
		input: z.unknown(),
	}),
	toolFinished: z.strictObject({
		sessionId: sessionIdSchema,
		callId: z.string().min(1).max(128),
		toolName: z.string().min(1).max(128),
		result: z.unknown(),
		isError: z.boolean(),
	}),
	approvalNeeded: z.strictObject({
		sessionId: sessionIdSchema,
		requestId: z.string().min(1).max(128),
		toolName: z.string().min(1).max(128),
		input: z.unknown(),
	}),
	questionAsked: z.strictObject({
		sessionId: sessionIdSchema,
		requestId: z.string().min(1).max(128),
		question: z.string().min(1).max(20_000),
		options: z.array(z.string().min(1).max(2000)).max(5).optional(),
	}),
	planProposed: z.strictObject({
		sessionId: sessionIdSchema,
		planId: planIdSchema,
		plan: submitPlanInputSchema,
	}),
	error: z.strictObject({
		sessionId: sessionIdSchema.optional(),
		message: z.string().min(1).max(20_000),
	}),
	turnFinished: z.strictObject({
		sessionId: sessionIdSchema,
		stopReason: z.string().max(128).optional(),
	}),
} as const;

export type EngineEventName = keyof typeof engineEventSchemas;
export type { ProposedPlan };
