import { z } from "zod";
import type { ResolvedTheme, ThemePreference } from "./api";
import { CROWN_PROVIDER_IDS } from "./providers";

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
	mode: z.enum(["plan", "act"]).optional(),
});
export const sendPayloadSchema = z
	.strictObject({
		sessionId: sessionIdSchema,
		text: z.string().min(1).max(200_000),
		providerId: providerIdSchema.optional(),
		modelId: z.string().min(1).max(256).optional(),
	})
	.refine(
		(value) =>
			(value.providerId === undefined) === (value.modelId === undefined),
		{ message: "Model selection is incomplete." },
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
