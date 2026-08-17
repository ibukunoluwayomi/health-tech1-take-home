/** @type {import('jest').Config} */
module.exports = {
	preset: "ts-jest",
	setupFiles: ["<rootDir>/tests/setup-env.ts"],
	globalSetup: "<rootDir>/tests/global-setup.ts",
	// tests share one db and truncate between cases, can't run in parallel
	maxWorkers: 1,
};
