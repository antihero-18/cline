import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { applyCrownDataEnvironment } from "../src/main/paths";

const env = process.env as Record<string, string | undefined>;

function restoreEnv(
	dir: string | undefined,
	dataDir: string | undefined,
): void {
	if (dir === undefined) delete env.CLINE_DIR;
	else env.CLINE_DIR = dir;
	if (dataDir === undefined) delete env.CLINE_DATA_DIR;
	else env.CLINE_DATA_DIR = dataDir;
}

describe("Crown data folders", () => {
	test("defaults to ~/.crown and ~/.crown/data", () => {
		const previousDir = env.CLINE_DIR;
		const previousDataDir = env.CLINE_DATA_DIR;
		try {
			delete env.CLINE_DIR;
			delete env.CLINE_DATA_DIR;
			const paths = applyCrownDataEnvironment();
			expect(paths.crownDir).toBe(join(homedir(), ".crown"));
			expect(paths.dataDir).toBe(join(homedir(), ".crown", "data"));
			expect(env.CLINE_DIR ?? "").toBe(paths.crownDir);
			expect(env.CLINE_DATA_DIR ?? "").toBe(paths.dataDir);
		} finally {
			restoreEnv(previousDir, previousDataDir);
		}
	});

	test("keeps CLINE_DIR and CLINE_DATA_DIR and resolves relative paths", () => {
		const previousDir = env.CLINE_DIR;
		const previousDataDir = env.CLINE_DATA_DIR;
		try {
			env.CLINE_DIR = "relative/crown";
			delete env.CLINE_DATA_DIR;
			const paths = applyCrownDataEnvironment();
			expect(paths.crownDir.endsWith(join("relative", "crown"))).toBe(true);
			expect(paths.dataDir).toBe(join(paths.crownDir, "data"));
			expect(env.CLINE_DATA_DIR ?? "").toBe(paths.dataDir);
		} finally {
			restoreEnv(previousDir, previousDataDir);
		}
	});
});
