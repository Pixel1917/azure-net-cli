import fs from 'node:fs/promises';
import ts from 'typescript';
import type { DomainType, TypeLayer } from './DomainNames.js';
import path from 'node:path';
import { getAggregatePath } from '../../utils/architecture.js';
import { appendBarrelExports } from '../../utils/fileUtils.js';

export const dtoFileName = (name: string, isQuery = name.endsWith('Query')): string =>
	`${isQuery ? 'Queries' : 'Commands'}/${name.replace(/^I(?=[A-Z])/, '')}`;

export const ensureDomainScaffold = async (context: string, aggregate: string, files: string[] = []) => {
	const root = path.join(getAggregatePath(context, aggregate), 'Domain');
	const exports = new Map<string, Set<string>>();
	const add = (dir: string, name?: string) => {
		const items = exports.get(dir) ?? new Set<string>();
		if (name) items.add('./' + name);
		exports.set(dir, items);
	};
	const layers = ['Resources', 'DTO/Commands', 'DTO/Queries', 'Ports', 'Enums'];
	for (const dir of layers) add(dir);
	for (const file of [...layers, ...files]) {
		const parts = file.split('/');
		while (parts.length) {
			const name = parts.pop()!;
			add(parts.join('/'), name);
		}
	}
	await Promise.all([...exports].map(([dir, names]) => appendBarrelExports(path.join(root, dir, 'index.ts'), [...names])));
};
export const getDomainTypes = async (contextName: string, domainName?: string): Promise<DomainType[]> => {
	const root = path.join(getAggregatePath(contextName, domainName ?? contextName), 'Domain');
	const result: DomainType[] = [];
	const readLayer = async (layer: TypeLayer, relative = ''): Promise<void> => {
		const directory = path.join(root, layer, relative);
		let entries;
		try {
			entries = await fs.readdir(directory, { withFileTypes: true });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
			throw error;
		}
		for (const entry of entries) {
			if (entry.isDirectory()) {
				await readLayer(layer, path.join(relative, entry.name));
				continue;
			}
			if (!entry.name.endsWith('.ts') || entry.name.endsWith('.d.ts') || entry.name === 'index.ts') continue;
			const content = await fs.readFile(path.join(directory, entry.name), 'utf8');
			const source = ts.createSourceFile(entry.name, content, ts.ScriptTarget.Latest);
			for (const node of source.statements) {
				if (
					!(
						ts.isClassDeclaration(node) ||
						ts.isTypeAliasDeclaration(node) ||
						ts.isEnumDeclaration(node) ||
						ts.isInterfaceDeclaration(node)
					) ||
					!node.name ||
					!node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ||
					node.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
				)
					continue;
				result.push({ name: node.name.text, layer, fileName: path.join(relative, entry.name.slice(0, -3)).split(path.sep).join('/') });
			}
		}
	};
	for (const layer of ['Ports', 'Resources', 'DTO', 'Enums', 'Types'] as const) await readLayer(layer);
	return result;
};
