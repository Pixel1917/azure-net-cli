import ts from 'typescript';
import path from 'node:path';
import { current, parseSource } from '../../utils/fileChanges.js';

export type ImportRequest = { from: string; names: string[]; typeOnly?: boolean };
const declarations = (source: ts.SourceFile) => {
	const names = new Set<string>();
	const add = (name: ts.BindingName) => {
		if (ts.isIdentifier(name)) names.add(name.text);
		else for (const item of name.elements) if (ts.isBindingElement(item)) add(item.name);
	};
	for (const s of source.statements) {
		if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) add(d.name);
		else if (ts.isImportDeclaration(s)) {
			const clause = s.importClause;
			if (clause?.name) add(clause.name);
			const bindings = clause?.namedBindings;
			if (bindings && ts.isNamedImports(bindings)) for (const e of bindings.elements) add(e.name);
			else if (bindings) add(bindings.name);
		} else if (ts.isExportDeclaration(s) && s.exportClause && ts.isNamedExports(s.exportClause))
			for (const e of s.exportClause.elements) names.add(e.name.text);
		else if ('name' in s && s.name && ts.isIdentifier(s.name as ts.Node)) names.add((s.name as ts.Identifier).text);
	}
	return names;
};
export const withImports = (content: string, requests: ImportRequest[]) => {
	const source = parseSource('input.ts', content);
	const taken = declarations(source);
	const edits: { position: number; text: string }[] = [];
	const lines: string[] = [];
	for (const { from, names, typeOnly = false } of requests) {
		const missing = new Set(names);
		let target: ts.NamedImports | undefined;
		for (const s of source.statements) {
			if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier) || s.moduleSpecifier.text !== from) continue;
			const clause = s.importClause;
			const bindings = clause?.namedBindings;
			if (!bindings || !ts.isNamedImports(bindings)) continue;
			if (clause.isTypeOnly === typeOnly) target = bindings;
			for (const spec of bindings.elements)
				if (!spec.propertyName && (typeOnly || (!clause.isTypeOnly && !spec.isTypeOnly))) missing.delete(spec.name.text);
		}
		if (!missing.size) continue;
		for (const name of missing) {
			if (taken.has(name)) throw new Error('Import conflict: ' + name);
			taken.add(name);
		}
		const list = [...missing].join(', ');
		const last = target?.elements.at(-1);
		if (last) edits.push({ position: last.end, text: ', ' + list });
		else lines.push('import ' + (typeOnly ? 'type ' : '') + '{ ' + list + " } from '" + from + "';");
	}
	for (const { position, text } of edits.sort((a, b) => b.position - a.position))
		content = content.slice(0, position) + text + content.slice(position);
	return lines.length ? lines.join('\n') + '\n' + content : content;
};
export const planBinding = async (root: string, context: string, presenter: string, service: string) => {
	const file = path.join(root, 'index.ts');
	const original = await current(file);
	const content = original?.trim() === 'export {};' ? '' : (original ?? '');
	const factory = 'use' + presenter;
	if (declarations(parseSource(file, content)).has(factory)) throw new Error('Presenter binding already exists: ' + factory);
	const provider = context + 'Context';
	const imports = withImports(content, [
		{ from: '@azure-net/kit/presentation', names: ['createProvider'] },
		{ from: '#contexts/' + context + '/Composition', names: [provider] },
		{ from: './' + presenter, names: [presenter] }
	]);
	const access = /^[a-zA-Z_$][\w$]*$/.test(service) ? '.' + service : '[' + JSON.stringify(service) + ']';
	return {
		file,
		original,
		updated:
			imports.trimEnd() +
			'\n\nexport const ' +
			factory +
			' = createProvider(() => new ' +
			presenter +
			'(' +
			provider +
			'.resolve()' +
			access +
			'));\n'
	};
};
