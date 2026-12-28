export type ProviderId = "anthropic" | "openai-native" | "gemini";

export interface CrownProvider {
	id: ProviderId;
	label: string;
}

/** The providers Crown shows in v1. Model lists come from @cline/llms. */
export const CROWN_PROVIDERS: readonly CrownProvider[] = [
	{ id: "anthropic", label: "Anthropic" },
	{ id: "openai-native", label: "OpenAI" },
	{ id: "gemini", label: "Google" },
];

export const CROWN_PROVIDER_IDS = CROWN_PROVIDERS.map(
	(provider) => provider.id,
);
