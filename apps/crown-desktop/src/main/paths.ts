import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface CrownPaths {
	crownDir: string;
	dataDir: string;
}

/**
 * Crown keeps its data in ~/.crown, apart from an installed Cline.
 * Set the variables before the engine loads, then return the resolved paths.
 */
export function applyCrownDataEnvironment(): CrownPaths {
	const crownDir = process.env.CLINE_DIR
		? resolve(process.env.CLINE_DIR)
		: join(homedir(), ".crown");
	const dataDir = process.env.CLINE_DATA_DIR
		? resolve(process.env.CLINE_DATA_DIR)
		: join(crownDir, "data");
	process.env.CLINE_DIR = crownDir;
	process.env.CLINE_DATA_DIR = dataDir;
	return { crownDir, dataDir };
}
