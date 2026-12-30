import { existsSync, rmSync } from "node:fs";

/**
 * Removes a test temp folder. Windows keeps files locked for a short time
 * after the engine and its SQLite store close, so retry before failing.
 */
export function removeTempDir(dir: string): void {
	if (!dir) {
		return;
	}
	rmSync(dir, {
		recursive: true,
		force: true,
		maxRetries: 10,
		retryDelay: 200,
	});
	if (existsSync(dir)) {
		throw new Error(`Temp folder is still busy and was not removed: ${dir}`);
	}
}
