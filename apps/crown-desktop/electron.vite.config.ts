import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
	main: {
		plugins: [externalizeDepsPlugin()],
		build: {
			rollupOptions: {
				input: {
					index: `${root}src/main/index.ts`,
					engine: `${root}src/engine/index.ts`,
				},
			},
		},
	},
	preload: {
		plugins: [externalizeDepsPlugin()],
		build: {
			rollupOptions: {
				input: `${root}src/preload/index.ts`,
				output: { format: "cjs", entryFileNames: "index.cjs" },
			},
		},
	},
	renderer: {
		root: `${root}src/renderer`,
		resolve: {
			alias: {
				"@": `${root}src/renderer/src`,
				"@shared": `${root}src/shared`,
			},
		},
		plugins: [react(), tailwindcss()],
		build: {
			rollupOptions: { input: `${root}src/renderer/index.html` },
		},
	},
});
