import path from 'node:path';
import ts from 'typescript';
import { parseSource } from '../utils/fileChanges.js';

export const domainExports = (files: Map<string, string>, root: string) => {
	const declarations = new Map<string, string>();
	const cache = new Map<string, ts.SourceFile>();
	const source = (file: string) => {
		const text = files.get(file);
		if (text === undefined) return;
		if (!cache.has(file)) cache.set(file, parseSource(file, text));
		return cache.get(file)!;
	};
	const exposes = (file: string, name: string, target: string, visited: Set<string>): boolean => {
		if (file === target) return true;
		if (visited.has(file)) return false;
		visited.add(file);
		for (const node of source(file)?.statements ?? []) {
			if (!ts.isExportDeclaration(node) || !node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue;
			if (
				node.exportClause &&
				(!ts.isNamedExports(node.exportClause) ||
					!node.exportClause.elements.some((s) => s.name.text === name && (s.propertyName ?? s.name).text === name))
			)
				continue;
			const ref = path.posix.join(path.posix.dirname(file), node.moduleSpecifier.text.replace(/\.[jt]s$/, ''));
			if (exposes(files.has(ref + '.ts') ? ref + '.ts' : ref + '/index.ts', name, target, visited)) return true;
		}
		return false;
	};
	const conflicts = new Set<string>();
	for (const file of [...files.keys()].sort()) {
		if (
			!file.startsWith(root + '/') ||
			!/^(DTO|Resources|Enums|Ports|Types)\//.test(file.slice(root.length + 1)) ||
			file.endsWith('/index.ts') ||
			file.endsWith('.d.ts')
		)
			continue;
		for (const node of source(file)?.statements ?? []) {
			if (
				!(
					ts.isInterfaceDeclaration(node) ||
					ts.isTypeAliasDeclaration(node) ||
					ts.isEnumDeclaration(node) ||
					ts.isClassDeclaration(node)
				) ||
				!node.name
			)
				continue;
			const flags = ts.getCombinedModifierFlags(node);
			if (!(flags & ts.ModifierFlags.Export) || flags & ts.ModifierFlags.Default) continue;
			const name = node.name.text;
			if (declarations.has(name) && declarations.get(name) !== file) conflicts.add(name);
			declarations.set(name, file);
		}
	}
	const missing = [...declarations].filter(([name, file]) => !exposes(root + '/index.ts', name, file, new Set())).map(([name]) => name);
	return { missing, conflicts: [...conflicts] };
};
