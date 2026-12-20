import fs from 'node:fs/promises';
import path from 'node:path';
import { getContextPath } from './architecture.js';
import { appendBarrelExports } from './fileUtils.js';

export async function domainRoots(context: string): Promise<string[]> {
	const root = getContextPath(context);
	const result: string[] = [];
	for (const entry of await fs.readdir(root, { withFileTypes: true })) {
		if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
		if (entry.name === 'Domain' || (context === 'SharedKernel' && entry.name === 'Contracts')) {
			result.push(path.join(root, entry.name));
		} else if (context !== 'SharedKernel') {
			const domain = path.join(root, entry.name, 'Domain');
			try {
				if ((await fs.stat(domain)).isDirectory()) result.push(domain);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
			}
		}
	}
	return result.sort();
}

/** Add exports for this directory's files and immediate child barrels only. */
export async function updateDomainIndexes(directory: string): Promise<number> {
	const entries = await fs.readdir(directory, { withFileTypes: true });
	const children = entries
		.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
		.sort((a, b) => a.name.localeCompare(b.name));
	let count = 1;
	for (const child of children) count += await updateDomainIndexes(path.join(directory, child.name));
	const files = entries
		.filter((e) => e.isFile() && e.name.endsWith('.ts') && !e.name.endsWith('.d.ts') && e.name !== 'index.ts')
		.map((e) => e.name.slice(0, -3))
		.sort();
	const stems = new Set(files);
	await appendBarrelExports(path.join(directory, 'index.ts'), [
		...files.map((name) => './' + name),
		...children.map((child) => './' + child.name + (stems.has(child.name) ? '/index' : ''))
	]);
	return count;
}
