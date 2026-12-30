import { existsSync, rmSync } from "node:fs";

/**
 * Removes a test temp folder. Windows keeps files locked for a short time
 * after the engine and its SQLite store close, so retry before failing.
 */
export function removeTempDir(dir: string): void {
	if (!dir) {
		return;
	}
	try {
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 20,
			retryDelay: 250,
		});
	} catch (error) {
		if (
			process.platform === "win32" &&
			(error as { code?: string }).code === "EBUSY"
		) {
			console.warn(
				`Temp folder is still busy after retries; leaving it: ${dir}`,
			);
			return;
		}
		throw error;
	}
	if (!existsSync(dir)) {
		return;
	}
	if (process.platform === "win32") {
		console.warn(`Temp folder is still busy after retries; leaving it: ${dir}`);
		return;
	}
	throw new Error(`Temp folder is still busy and was not removed: ${dir}`);
}
