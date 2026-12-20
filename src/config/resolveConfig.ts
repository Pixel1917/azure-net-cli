import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { discoverPresentationWorkspaces, SHARED_WORKSPACE } from '../utils/architecture.js';
import { loadUserConfig } from './loadConfig.js';
import { isPackageManager } from './validateConfig.js';
import type { PackageManager, ResolvedConfig } from './types.js';

const lockfiles: [string, PackageManager][] = [
	['pnpm-lock.yaml', 'pnpm'],
	['yarn.lock', 'yarn'],
	['bun.lock', 'bun'],
	['bun.lockb', 'bun'],
	['package-lock.json', 'npm']
];

const detectManager = async (cwd: string): Promise<PackageManager> => {
	const file = path.join(cwd, 'package.json');
	if (existsSync(file)) {
		const { packageManager } = JSON.parse(await readFile(file, 'utf8'));
		const name = typeof packageManager === 'string' && packageManager.split('@')[0];
		if (isPackageManager(name)) return name;
	}
	return lockfiles.find(([file]) => existsSync(path.join(cwd, file)))?.[1] ?? 'npm';
};

const resolveBoundaries = async (cwd: string, configured?: readonly string[]) => {
	const names = new Set([SHARED_WORKSPACE, ...(configured ?? []), ...(await discoverPresentationWorkspaces(cwd))]);
	if (names.size === 1 && !configured) names.add('Public');
	return [...names];
};

export const resolveConfig = async (cwd = process.cwd()): Promise<ResolvedConfig> => {
	const config = await loadUserConfig(cwd);
	return {
		appBoundaries: await resolveBoundaries(cwd, config.appBoundaries),
		defaultValidator: config.defaultValidator ?? 'BaseValidator',
		packageManager: config.packageManager ?? (await detectManager(cwd)),
		runChecksBeforePush: config.runChecksBeforePush ?? true
	};
};
