import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';

export const resolveTypeFile = async (target: string | null) => {
	if (!target) return null;
	const stem = target.replace(/\.[jt]s$/, '');
	for (const candidate of [stem + '.ts', path.join(target, 'index.ts')]) {
		if ((await fs.stat(candidate).catch(() => null))?.isFile()) return candidate;
	}
	return null;
};

export const findDtoImport = (source: ts.SourceFile, local: string) => {
	for (const statement of source.statements) {
		if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
		const bindings = statement.importClause?.namedBindings;
		if (!bindings || !ts.isNamedImports(bindings)) continue;
		const spec = bindings.elements.find((item) => item.name.text === local);
		if (spec) return { importPath: statement.moduleSpecifier.text, typeName: (spec.propertyName ?? spec.name).text };
	}
};

export const addRuntimeImports = (source: ts.SourceFile, content: string, names: Set<string>, moduleName: string) => {
	const missing = new Set(names);
	for (const statement of source.statements) {
		if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
		const clause = statement.importClause;
		const bindings = clause?.namedBindings;
		if (!bindings || !ts.isNamedImports(bindings)) continue;
		for (const spec of bindings.elements) {
			const name = spec.name.text;
			if (!missing.has(name)) continue;
			if (
				statement.moduleSpecifier.text !== moduleName ||
				(spec.propertyName ?? spec.name).text !== name ||
				clause?.isTypeOnly ||
				spec.isTypeOnly
			)
				throw new Error('Cannot add runtime import ' + name + ' from ' + moduleName + '. Resolve the conflicting import first.');
			missing.delete(name);
		}
	}
	return missing.size ? 'import { ' + [...missing].join(', ') + " } from '" + moduleName + "';\n" + content : content;
};
const extractInterfaceBody = (content: string, interfaceName: string): string | null => {
	const source = ts.createSourceFile('Domain.ts', content, ts.ScriptTarget.Latest, true);
	const declaration = source.statements.find((node) => ts.isInterfaceDeclaration(node) && node.name.text === interfaceName) as
		| ts.InterfaceDeclaration
		| undefined;
	return declaration ? content.slice(declaration.members.pos, declaration.end - 1) : null;
};

export const findInterfaceBodyByExportGraph = async (
	entryFilePath: string,
	interfaceName: string,
	visited: Set<string> = new Set()
): Promise<string | null> => {
	const resolvedPath = path.resolve(entryFilePath);
	if (visited.has(resolvedPath)) return null;
	visited.add(resolvedPath);

	let content = '';
	try {
		content = await fs.readFile(resolvedPath, 'utf-8');
	} catch {
		return null;
	}

	const direct = extractInterfaceBody(content, interfaceName);
	if (direct !== null) return direct;

	const exportRegex = /export\s+(?:\*|\{[^}]+\})\s+from\s+['"]([^'"]+)['"]/g;
	let match: RegExpExecArray | null;
	while ((match = exportRegex.exec(content)) !== null) {
		const exportPath = match[1];
		if (!exportPath || !exportPath.startsWith('.')) continue;
		const nextPath = await resolveTypeFile(path.resolve(path.dirname(resolvedPath), exportPath));
		if (!nextPath) continue;
		const nested = await findInterfaceBodyByExportGraph(nextPath, interfaceName, visited);
		if (nested !== null) return nested;
	}

	return null;
};

export const findInterfaceBodyByScan = async (rootDir: string, interfaceName: string): Promise<string | null> => {
	const queue: string[] = [rootDir];
	while (queue.length) {
		const current = queue.shift();
		if (!current) continue;
		let entries: import('node:fs').Dirent[] = [];
		try {
			entries = await fs.readdir(current, { withFileTypes: true });
		} catch {
			continue;
		}

		for (const entry of entries) {
			const absolute = path.join(current, entry.name);
			if (entry.isDirectory()) {
				queue.push(absolute);
				continue;
			}
			if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
			const content = await fs.readFile(absolute, 'utf-8');
			const body = extractInterfaceBody(content, interfaceName);
			if (body !== null) return body;
		}
	}
	return null;
};
