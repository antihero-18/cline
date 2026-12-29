import { ProviderSettingsManager } from "@cline/core";
import { getModelsForProvider, getProvider } from "@cline/llms";
import type {
	ModelOption,
	ProviderKeyStatus,
	ProviderModels,
} from "../shared/api";
import {
	CROWN_PROVIDERS,
	type ProviderId,
	pickDefaultModelId,
} from "../shared/providers";

export interface ProviderService {
	listKeys(): Promise<ProviderKeyStatus[]>;
	saveKey(providerId: ProviderId, apiKey: string): Promise<ProviderKeyStatus>;
	removeKey(providerId: ProviderId): Promise<ProviderKeyStatus>;
	listModels(): Promise<ProviderModels[]>;
}

/**
 * Stores provider API keys with the engine's own file (owner-only permissions)
 * so the desktop app and future CLI share them. Keys never go back to the renderer.
 */
export function createProviderService(): ProviderService {
	const manager = new ProviderSettingsManager();

	const status = (providerId: ProviderId): ProviderKeyStatus => ({
		providerId,
		hasKey: Boolean(manager.getProviderSettings(providerId)?.apiKey?.trim()),
	});

	return {
		async listKeys() {
			return CROWN_PROVIDERS.map((provider) => status(provider.id));
		},

		async saveKey(providerId, apiKey) {
			const existing = manager.getProviderSettings(providerId);
			manager.saveProviderSettings({
				...(existing ?? {}),
				provider: providerId,
				apiKey: apiKey.trim(),
			});
			return status(providerId);
		},

		async removeKey(providerId) {
			const state = manager.read();
			if (state.providers[providerId]) {
				const providers = { ...state.providers };
				delete providers[providerId];
				const next = {
					...state,
					providers,
					...(state.lastUsedProvider === providerId
						? { lastUsedProvider: undefined }
						: {}),
				};
				manager.write(next);
			}
			return status(providerId);
		},

		async listModels() {
			const result: ProviderModels[] = [];
			for (const provider of CROWN_PROVIDERS) {
				const [info, models] = await Promise.all([
					getProvider(provider.id),
					getModelsForProvider(provider.id, { filter: "chat" }),
				]);
				const options: ModelOption[] = Object.values(models).map((model) => ({
					id: model.id,
					name: model.name ?? model.id,
				}));
				result.push({
					providerId: provider.id,
					label: provider.label,
					defaultModelId: pickDefaultModelId(
						provider.id,
						info?.defaultModelId ?? "",
						options.map((option) => option.id),
					),
					models: options,
				});
			}
			return result;
		},
	};
}
