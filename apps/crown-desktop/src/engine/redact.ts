import { ProviderSettingsManager } from "@cline/core";
import { CROWN_PROVIDERS } from "../shared/providers";

const SECRET_PATTERNS = [
	/sk-[A-Za-z0-9_-]{8,}/g,
	/nvapi-[A-Za-z0-9_-]{8,}/g,
	/AIza[A-Za-z0-9_-]{10,}/g,
];

/**
 * Removes API keys from text before it is logged or shown in the chat.
 * Stored keys are matched exactly; common key shapes are caught by pattern.
 */
export function redactSecrets(text: string): string {
	let next = text;
	for (const pattern of SECRET_PATTERNS) {
		next = next.replace(pattern, "[redacted]");
	}
	try {
		const settings = new ProviderSettingsManager();
		for (const provider of CROWN_PROVIDERS) {
			const key = settings.getProviderSettings(provider.id)?.apiKey?.trim();
			if (key && key.length >= 4) {
				next = next.split(key).join("[redacted]");
			}
		}
	} catch {
		// If the settings file cannot be read, the pattern pass still applies.
	}
	return next;
}
