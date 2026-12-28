import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// tests/package runs on node:test against dist (pnpm test:dist).
		exclude: [...configDefaults.exclude, "tests/package/**"],
		coverage: {
			provider: "v8",
			include: ["src/**/*.ts"],
			exclude: ["src/index.ts", "src/types.ts", "src/stores/types.ts"],
			thresholds: {
				statements: 100,
				branches: 100,
				functions: 100,
				lines: 100,
			},
		},
	},
});
