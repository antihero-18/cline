import { ipcMain } from "electron";
import { SHELL_CHANNELS } from "../shared/channels";
import { providerIdPayloadSchema, saveProviderKeySchema } from "../shared/ipc";
import type { ProviderId } from "../shared/providers";
import type { ProviderService } from "./providers";

export function registerProviderIpc(providers: ProviderService): void {
	ipcMain.handle(SHELL_CHANNELS.providersList, () => providers.listKeys());

	ipcMain.handle(SHELL_CHANNELS.providerSaveKey, async (_event, input) => {
		const { providerId, apiKey } = saveProviderKeySchema.parse(input);
		return await providers.saveKey(providerId as ProviderId, apiKey);
	});

	ipcMain.handle(SHELL_CHANNELS.providerRemoveKey, async (_event, input) => {
		const { providerId } = providerIdPayloadSchema.parse(input);
		return await providers.removeKey(providerId as ProviderId);
	});

	ipcMain.handle(SHELL_CHANNELS.modelsList, () => providers.listModels());
}
