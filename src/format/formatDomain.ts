import fs from 'node:fs/promises';
import path from 'node:path';
import prompts from 'prompts';
import ts from 'typescript';
import { discoverContexts } from '../utils/architecture.js';
import { domainRoots } from '../utils/domainFiles.js';
import { domainProject, type TextEdit } from './domainProject.js';

export interface FormatDomainOptions {
	context?: string;
	all?: boolean;
	formatTypes?: boolean;
	dryRun?: boolean;
	yes?: boolean;
}
const interfaceName = (name: string) => (/^I[A-Z]/.test(name) ? name : 'I' + name[0]!.toUpperCase() + name.slice(1));
const inside = (file: string, root: string) => {
	const relative = path.relative(root, file);
	return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};

export default async function formatDomain(options: FormatDomainOptions = {}): Promise<void> {
	const contexts = await discoverContexts();
	if (options.context && options.all) throw new Error('Choose --context or --all, not both.');
	let selected: string[];
	if (options.all) selected = contexts;
	else if (options.context) {
		if (!contexts.includes(options.context)) throw new Error('Unknown context: ' + options.context);
		selected = [options.context];
	} else {
		if (!contexts.length) {
			console.log('No contexts found.');
			return;
		}
		const { context } = await prompts({
			type: 'select',
			name: 'context',
			message: 'Format domain in:',
			choices: [
				...contexts.map((value) => ({ title: value, value })),
				{ title: 'All contexts (review changes carefully)', value: '__all__' }
			]
		});
		if (!context) return;
		selected = context === '__all__' ? contexts : [context];
	}
	const roots = (await Promise.all(selected.map(domainRoots))).flat();
	if (!roots.length) {
		console.log('No domain directories found.');
		return;
	}
	const project = await domainProject();
	const targets = [...project.contents.keys()].filter(
		(file) => /\.[cm]?tsx?$/.test(file) && !file.endsWith('.d.ts') && roots.some((root) => inside(file, root))
	);
	const messages: string[] = [];
	const warnings = new Set<string>();
	try {
		for (const file of targets) {
			const errors = project.service.getSyntacticDiagnostics(file);
			if (errors.length)
				throw new Error(
					`Cannot format invalid TypeScript in ${file}: ${errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n')}. No files were written.`
				);
		}
		// Refresh symbols after each rename: later declarations may have moved and aliases changed.
		while (true) {
			const program = project.service.getProgram()!;
			const checker = program.getTypeChecker();
			let candidate: { file: string; node: ts.InterfaceDeclaration | ts.EnumDeclaration; name: string } | undefined;
			for (const file of targets) {
				const source = program.getSourceFile(file)!;
				const visit = (node: ts.Node): void => {
					if (candidate) return;
					if (ts.isInterfaceDeclaration(node) || ts.isEnumDeclaration(node)) {
						const name = ts.isInterfaceDeclaration(node)
							? interfaceName(node.name.text)
							: node.name.text.endsWith('Enum')
								? node.name.text
								: node.name.text + 'Enum';
						if (name !== node.name.text) candidate = { file, node, name };
					}
					ts.forEachChild(node, visit);
				};
				visit(source);
				if (candidate) break;
			}
			if (!candidate) break;
			const { file, node, name } = candidate;
			const old = node.name.text;
			const collision = checker
				.getSymbolsInScope(node, ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
				.find((symbol) => symbol.name === name);
			if (collision) throw new Error(`Rename collision in ${file}: ${old} -> ${name}. No files were written.`);
			for (const [virtual, actual] of project.actual) {
				if (!actual.endsWith('.svelte')) continue;
				for (const statement of program.getSourceFile(virtual)!.statements) {
					if (
						!ts.isImportDeclaration(statement) ||
						!statement.importClause?.namedBindings ||
						!ts.isNamespaceImport(statement.importClause.namedBindings)
					)
						continue;
					const module = checker.getSymbolAtLocation(statement.moduleSpecifier);
					if (
						module &&
						checker
							.getExportsOfModule(module)
							.some(
								(symbol) =>
									(symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol) ===
									checker.getSymbolAtLocation(node.name)
							)
					) {
						throw new Error(`Cannot safely rename a namespace reference in ${actual}. Use a named import first. No files were written.`);
					}
				}
			}
			const locations = project.service.findRenameLocations(file, node.name.getStart(), false, false, {
				providePrefixAndSuffixTextForRename: true
			});
			if (!locations?.length) throw new Error(`Cannot safely rename ${old} in ${file}. No files were written.`);
			const edits = new Map<string, TextEdit[]>();
			for (const location of locations) {
				const actual = project.actual.get(location.fileName);
				if (!actual) throw new Error(`Rename touches a file outside src: ${location.fileName}. No files were written.`);
				let replacement = (location.prefixText ?? '') + name + (location.suffixText ?? '');
				const source = program.getSourceFile(location.fileName)!;
				let position: ts.Node = source;
				const locate = (child: ts.Node): void => {
					if (child.getStart() <= location.textSpan.start && child.end > location.textSpan.start) {
						position = child;
						ts.forEachChild(child, locate);
					}
				};
				locate(source);
				const conflict = checker
					.getSymbolsInScope(position, ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
					.find((symbol) => symbol.name === name);
				if (
					conflict &&
					(conflict.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(conflict) : conflict) !== checker.getSymbolAtLocation(node.name)
				) {
					throw new Error(`Rename collision in ${actual}: ${old} -> ${name}. No files were written.`);
				}
				if (actual.endsWith('.svelte')) {
					const source = program.getSourceFile(location.fileName)!;
					const imports: ts.ImportSpecifier[] = [];
					for (const statement of source.statements) {
						if (
							ts.isImportDeclaration(statement) &&
							statement.importClause?.namedBindings &&
							ts.isNamedImports(statement.importClause.namedBindings)
						)
							imports.push(...statement.importClause.namedBindings.elements);
					}
					const specifier = imports.find((item) => (item.propertyName ?? item.name).getStart() === location.textSpan.start);
					if (specifier) replacement = specifier.propertyName ? name : `${name} as ${specifier.name.text}`;
					else {
						// Keep local Svelte names stable, including references in template expressions.
						const named = imports.some((item) => {
							const symbol = checker.getSymbolAtLocation(item.name);
							return symbol && checker.getAliasedSymbol(symbol) === checker.getSymbolAtLocation(node.name);
						});
						if (named) continue;
						throw new Error(
							`Cannot safely rename a namespace/default reference in ${actual}. Use a named import first. No files were written.`
						);
					}
				}
				const list = edits.get(actual) ?? [];
				list.push({ start: location.textSpan.start, length: location.textSpan.length, text: replacement });
				edits.set(actual, list);
			}
			for (const [file, changes] of edits) project.apply(file, changes);
			messages.push(`${path.relative(process.cwd(), file)}: ${old} -> ${name}`);
		}

		if (options.formatTypes) {
			const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
			for (const file of targets) {
				let source = project.service.getProgram()!.getSourceFile(file)!;
				const edits: TextEdit[] = [];
				const visit = (node: ts.Node): void => {
					if (!ts.isInterfaceDeclaration(node)) {
						ts.forEachChild(node, visit);
						return;
					}
					let changed = 0;
					const transformed = ts.transform(node, [
						(context) => (root) => {
							const transform: ts.Visitor = (node) => {
								const updated = ts.visitEachChild(node, transform, context);
								if (!ts.isPropertySignature(updated) || !updated.type) return updated;
								let type = updated.type;
								while (ts.isParenthesizedTypeNode(type)) type = type.type;
								if (!ts.isUnionTypeNode(type)) return updated;
								const types = type.types.filter((type) => !(ts.isLiteralTypeNode(type) && type.literal.kind === ts.SyntaxKind.NullKeyword));
								if (!types.length || types.length === type.types.length) return updated;
								changed++;
								return ts.factory.updatePropertySignature(
									updated,
									updated.modifiers,
									updated.name,
									updated.questionToken ?? ts.factory.createToken(ts.SyntaxKind.QuestionToken),
									types.length === 1 ? types[0] : ts.factory.createUnionTypeNode(types)
								);
							};
							return ts.visitNode(root, transform) as ts.InterfaceDeclaration;
						}
					]);
					if (changed) {
						const result = transformed.transformed[0]!;
						ts.setEmitFlags(result, ts.EmitFlags.NoLeadingComments);
						edits.push({
							start: node.getStart(),
							length: node.getEnd() - node.getStart(),
							text: printer.printNode(ts.EmitHint.Unspecified, result, source)
						});
						messages.push(`${path.relative(process.cwd(), file)}: ${changed} nullable properties -> optional`);
					}
					transformed.dispose();
				};
				visit(source);
				if (edits.length) project.apply(file, edits);
				const program = project.service.getProgram()!;
				const checker = program.getTypeChecker();
				source = program.getSourceFile(file)!;
				const missing = new Map<string, { arity: number; nodes: ts.Identifier[] }>();
				const collect = (node: ts.Node): void => {
					if (ts.isTypeReferenceNode(node)) {
						if (ts.isIdentifier(node.typeName) && !checker.getSymbolAtLocation(node.typeName)?.declarations?.length) {
							const entry = missing.get(node.typeName.text) ?? { arity: 0, nodes: [] };
							entry.arity = Math.max(entry.arity, node.typeArguments?.length ?? 0);
							entry.nodes.push(node.typeName);
							missing.set(node.typeName.text, entry);
						} else if (ts.isQualifiedName(node.typeName) && !checker.getSymbolAtLocation(node.typeName))
							warnings.add(`${file}: unresolved qualified type ${node.typeName.getText(source)} needs manual review`);
					}
					ts.forEachChild(node, collect);
				};
				collect(source);
				const replacements: TextEdit[] = [];
				const declarations: string[] = [];
				const usedNames = new Set<string>();
				for (const [old, entry] of missing) {
					const name = interfaceName(old);
					if (
						usedNames.has(name) ||
						checker
							.getSymbolsInScope(source, ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
							.some((symbol) => symbol.name === name)
					)
						throw new Error(`Placeholder name collision: ${old} -> ${name} in ${file}. No files were written.`);
					usedNames.add(name);
					for (const node of entry.nodes)
						if (name !== old) replacements.push({ start: node.getStart(), length: node.getWidth(), text: name });
					const generic = entry.arity ? `<${Array.from({ length: entry.arity }, (_, i) => `_T${i + 1} = unknown`).join(', ')}>` : '';
					declarations.push(`// TODO: define the missing domain contract.\ninterface ${name}${generic} {}`);
					messages.push(`${path.relative(process.cwd(), file)}: added local empty ${name}${generic}`);
				}
				if (declarations.length) {
					replacements.push({ start: source.text.length, length: 0, text: '\n\n' + declarations.join('\n\n') + '\n' });
					project.apply(file, replacements);
				}
			}
		}
		const changed = [...project.contents].filter(([file, text]) => text !== project.original.get(file));
		for (const message of messages) console.log(message);
		for (const warning of warnings) console.warn(warning);
		console.log(`Domain format: ${changed.length} files. Filenames are preserved. References outside selected contexts may be updated.`);
		if (options.formatTypes)
			console.warn('WARNING: optional fields no longer accept null. Empty interfaces are placeholders, not validation or complete models.');
		if (options.dryRun || !changed.length) return;
		if (!options.yes) {
			const { confirm } = await prompts({
				type: 'confirm',
				name: 'confirm',
				message: `Apply changes to ${changed.length} files?`,
				initial: false
			});
			if (!confirm) return;
		}
		// Check every file before the first write so concurrent edits are not overwritten.
		for (const [file] of changed)
			if ((await fs.readFile(file, 'utf8')) !== project.original.get(file))
				throw new Error(`File changed while planning: ${file}. No files were written.`);
		for (const [file, text] of changed) await fs.writeFile(file, text);
		console.log(`Updated ${changed.length} files.`);
	} finally {
		project.service.dispose();
	}
}
