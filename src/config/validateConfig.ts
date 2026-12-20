import type { AzureNetConfig, PackageManager } from './types.js';

export const isPackageManager = (value: unknown): value is PackageManager =>
	value === 'pnpm' || value === 'npm' || value === 'bun' || value === 'yarn';

export const validateConfig = (value: unknown): AzureNetConfig => {
	if (!value || typeof value !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(value)))
		throw new Error('Expected a default-exported configuration object.');
	const config = { ...value } as AzureNetConfig;
	const { appBoundaries, defaultValidator, packageManager, runChecksBeforePush } = config;
	if (appBoundaries !== undefined) {
		if (!Array.isArray(appBoundaries)) throw new Error('appBoundaries must be an array.');
		const seen = new Set<string>();
		for (const name of appBoundaries) {
			if (typeof name !== 'string' || !/^[A-Z][A-Za-z0-9]*$/.test(name) || /^(ui|scopes|shell)$/i.test(name))
				throw new Error('appBoundaries must contain PascalCase names other than Ui, Scopes or Shell.');
			if (seen.has(name.toLowerCase())) throw new Error(`Duplicate app boundary: ${name}.`);
			seen.add(name.toLowerCase());
		}
	}
	if (defaultValidator !== undefined && (typeof defaultValidator !== 'string' || !/^[A-Z][A-Za-z0-9_]*$/.test(defaultValidator)))
		throw new Error('defaultValidator must be a PascalCase class name.');
	if (packageManager !== undefined && !isPackageManager(packageManager)) throw new Error('packageManager must be pnpm, npm, bun or yarn.');
	if (runChecksBeforePush !== undefined && typeof runChecksBeforePush !== 'boolean')
		throw new Error('runChecksBeforePush must be a boolean.');
	return config;
};
