export interface CrownProvider {
	id: "anthropic" | "openai-native" | "gemini";
	label: string;
}

/** The providers Crown shows in v1. Model lists come from @cline/llms in Phase 2. */
export const CROWN_PROVIDERS: readonly CrownProvider[] = [
	{ id: "anthropic", label: "Anthropic" },
	{ id: "openai-native", label: "OpenAI" },
	{ id: "gemini", label: "Google" },
];
