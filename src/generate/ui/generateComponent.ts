import fs from 'node:fs/promises';
import path from 'node:path';
import prompts from 'prompts';
import { getPresentationPath, getPresentationImportPath, normalizePascalName, selectWorkspace } from '../../utils/architecture.js';

import { applyChanges } from '../../utils/fileChanges.js';

export type ComponentKind = 'core' | 'page' | 'scopes' | 'composition';
const folders: Record<ComponentKind, string> = { core: 'Core', page: 'Page', scopes: 'Scopes', composition: 'Composite' };

export function componentSegments(value: string): string[] {
	if (!value.trim()) return [];
	if (value.includes('\\') || value.startsWith('/') || value.split('/').some((part) => !part || part === '.' || part === '..'))
		throw new Error('Use a relative slash-separated component path, without . or ..');
	return value.split('/').map(normalizePascalName);
}

export async function planComponent(root: string, componentPath: string) {
	const parts = componentSegments(componentPath);
	if (!parts.length) throw new Error('Component name is required');
	const name = parts.at(-1)!;
	const directory = path.join(root, ...parts);
	if (
		await fs.lstat(directory).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== 'ENOENT') throw error;
		})
	)
		throw Object.assign(new Error('Component already exists: ' + directory), { code: 'EEXIST' });
	const files = {
		'Component.svelte': `<script lang="ts">\n\timport type { I${name}Props } from './Types';\n\timport styles from './Style.module.scss';\n\n\tlet { children }: I${name}Props = $props();\n</script>\n\n<div class={styles.root}>\n\t{@render children?.()}\n</div>\n`,
		'Types.ts': `import type { Snippet } from 'svelte';\n\nexport interface I${name}Props {\n\tchildren?: Snippet;\n}\n`,
		'Style.module.scss': '.root {\n\tmin-width: 0;\n}\n',
		'index.ts': `export { default as ${name} } from './Component.svelte';\n`
	};
	return {
		directory,
		name,
		parts,
		changes: Object.entries(files).map(([file, updated]) => ({ file: path.join(directory, file), original: null, updated }))
	};
}
export async function writeComponent(root: string, componentPath: string) {
	const plan = await planComponent(root, componentPath);
	await applyChanges(plan.changes);
	return plan.directory;
}
export type ComponentOptions = { boundary?: string; name?: string; scope?: string };
export const componentWorkspace = async (boundary?: string) =>
	boundary ? { path: getPresentationPath(boundary), alias: getPresentationImportPath(boundary) } : selectWorkspace(false);
export const askName = async (): Promise<string | undefined> => {
	const { name } = await prompts({
		type: 'text',
		name: 'name',
		message: 'Component name or relative path (e.g. Card or Catalog/Card):',
		validate: (value: string) => {
			try {
				return componentSegments(value).length > 0 || 'Component name is required';
			} catch (error) {
				return (error as Error).message;
			}
		}
	});
	return name;
};
const directories = async (root: string) => {
	const entries = await fs.readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
		if (error.code === 'ENOENT') return [];
		throw error;
	});
	return entries.filter((e) => e.isDirectory() && /^[A-Z][A-Za-z0-9]*$/.test(e.name)).map((e) => e.name);
};
export default async function generateComponent(kind?: ComponentKind, options: ComponentOptions = {}) {
	const workspace = await componentWorkspace(options.boundary);
	if (!workspace) return;
	if (!kind) {
		const answer = await prompts({
			type: 'select',
			name: 'kind',
			message: 'Component category:',
			choices: Object.entries(folders).map(([value, title]) => ({ value, title }))
		});
		if (!answer.kind) return;
		kind = answer.kind as ComponentKind;
	}
	let root = path.join(workspace.path, 'Ui', 'Components', folders[kind]);
	if (kind === 'scopes') {
		let scope = options.scope;
		if (!scope) {
			const existing = [...new Set([...(await directories(root)), ...(await directories(path.join(workspace.path, 'Scopes')))])].sort();
			const answer = await prompts({
				type: 'select',
				name: 'scope',
				message: 'UI scope:',
				choices: [...existing.map((name) => ({ title: name, value: name })), { title: 'Create new scope', value: '__new__' }]
			});
			if (!answer.scope) return;
			scope = answer.scope;
			if (scope === '__new__') {
				const created = await prompts({
					type: 'text',
					name: 'name',
					message: 'Scope name:',
					validate: (value: string) => {
						try {
							normalizePascalName(value);
							return true;
						} catch (error) {
							return (error as Error).message;
						}
					}
				});
				if (!created.name) return;
				scope = normalizePascalName(created.name);
			}
		}
		if (!scope) return;
		root = path.join(root, normalizePascalName(scope));
	} else if (options.scope) throw new Error('--scope is only valid for component scopes.');
	const name = options.name ?? (await askName());
	if (!name) return;
	console.log(`Component generated: ${await writeComponent(root, name)}`);
}
