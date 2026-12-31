export type ProviderId = "anthropic" | "openai-native" | "gemini" | "nvidia";

export type ThinkingLevel = "low" | "medium" | "high";

export const THINKING_LEVELS: readonly ThinkingLevel[] = [
	"low",
	"medium",
	"high",
];

/**
 * Gemini 3 and 4 families accept a thinking level. Other models do not show
 * the setting and keep their own default.
 */
export function supportsThinkingLevel(
	providerId: ProviderId,
	modelId: string,
): boolean {
	return providerId === "gemini" && /^gemini-(3|4)([.-]|$)/i.test(modelId);
}

export function defaultThinkingLevel(
	providerId: ProviderId,
	modelId: string,
): ThinkingLevel | undefined {
	return supportsThinkingLevel(providerId, modelId) ? "low" : undefined;
}

export interface CrownProvider {
	id: ProviderId;
	label: string;
}

/** The providers Crown shows in v1. Model lists come from @cline/llms. */
export const CROWN_PROVIDERS: readonly CrownProvider[] = [
	{ id: "anthropic", label: "Anthropic" },
	{ id: "openai-native", label: "OpenAI" },
	{ id: "gemini", label: "Google" },
	{ id: "nvidia", label: "NVIDIA" },
];

export const CROWN_PROVIDER_IDS = CROWN_PROVIDERS.map(
	(provider) => provider.id,
);

/**
 * Defaults that differ from the catalog default. Google starts on a cheap
 * Flash model instead of the top-tier default.
 */
export const CROWN_DEFAULT_MODEL_IDS: Partial<Record<ProviderId, string>> = {
	gemini: "gemini-3.5-flash-lite",
};

/** Picks the model Crown uses when the user has not picked one. */
export function pickDefaultModelId(
	providerId: ProviderId,
	catalogDefault: string,
	modelIds: readonly string[],
): string {
	const preferred = CROWN_DEFAULT_MODEL_IDS[providerId];
	if (preferred && modelIds.includes(preferred)) {
		return preferred;
	}
	if (providerId === "gemini") {
		const flash = modelIds.find(
			(id) => /flash/i.test(id) && !/image|preview/i.test(id),
		);
		if (flash) {
			return flash;
		}
	}
	if (catalogDefault && modelIds.includes(catalogDefault)) {
		return catalogDefault;
	}
	return modelIds[0] ?? catalogDefault;
}
