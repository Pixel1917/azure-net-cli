import { applyChanges } from '../../utils/fileChanges.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import prompts from 'prompts';
import { getContextPath, normalizePascalName } from '../../utils/architecture.js';
import { httpSourcePath, httpSourceImport } from '../../utils/httpSources.js';
import { getRepositoryMeta } from '../repository/RepositoryNames.js';

export interface CompositionRegistration {
	context: string;
	aggregate: string;
	repository: string;
	datasource: string;
}

const unwrap = (node: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node);
const propertyName = (node: ts.ObjectLiteralElementLike) =>
	node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) ? node.name.text : undefined;

const exported = (source: ts.SourceFile, name: string) =>
	source.statements.some(
		(s) =>
			(ts.isVariableStatement(s) &&
				s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
				s.declarationList.declarations.some((d) => d.name.getText(source) === name)) ||
			(ts.isExportDeclaration(s) &&
				!s.isTypeOnly &&
				!s.moduleSpecifier &&
				s.exportClause &&
				ts.isNamedExports(s.exportClause) &&
				s.exportClause.elements.some((e) => !e.isTypeOnly && e.name.text === name && (e.propertyName ?? e.name).text === name))
	);
export function mergeComposition(content: string, input: CompositionRegistration): string {
	const context = normalizePascalName(input.context);
	const aggregate = normalizePascalName(input.aggregate);
	const datasource = normalizePascalName(input.datasource);
	const meta = getRepositoryMeta(input.repository);
	const providerBinding = datasource.replace(/Datasource$/, '') + 'HttpProvider';
	const imports = [
		['CompositionRoot', '@azure-net/kit'],
		[`HttpProvider as ${providerBinding}`, httpSourceImport(datasource)],
		[meta.className, `#contexts/${context}/${aggregate}/Infrastructure/Repositories/${meta.className}`],
		[meta.useCasesClassName, `#contexts/${context}/${aggregate}/Application/UseCases/${meta.useCasesClassName}`]
	] as const;
	const registration = `${meta.useCasesClassName}: () => new ${meta.useCasesClassName}(new ${meta.className}(${providerBinding}.${datasource}))`;
	if (!content.trim())
		return (
			imports.map(([name, from]) => `import { ${name} } from '${from}';`).join('\n') +
			`\n\nexport const ${context}Context = new CompositionRoot({\n dependsOn: { ${providerBinding} },\n register: ({ ${providerBinding} }) => ({\n  ${registration}\n })\n});\n`
		);
	const source = ts.createSourceFile('Composition.ts', content, ts.ScriptTarget.Latest, true);
	if ((source as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length)
		throw new Error('Composition.ts contains syntax errors; automatic edit refused.');
	const edits: { start: number; end: number; text: string }[] = [];
	const missing: string[] = [];
	for (const [importName, from] of imports) {
		const [originalName, name = originalName!] = importName.split(' as ');
		let found = false;
		for (const statement of source.statements) {
			if (ts.isImportDeclaration(statement)) {
				const bindings = statement.importClause?.namedBindings;
				if (statement.importClause?.name?.text === name || (bindings && ts.isNamespaceImport(bindings) && bindings.name.text === name))
					throw new Error('Import binding collision for ' + name);
				if (bindings && ts.isNamedImports(bindings))
					for (const entry of bindings.elements) {
						if (entry.name.text !== name) continue;
						if (
							statement.moduleSpecifier.getText(source).slice(1, -1) !== from ||
							(entry.propertyName?.text ?? entry.name.text) !== originalName ||
							statement.importClause?.isTypeOnly ||
							entry.isTypeOnly
						)
							throw new Error(`Import collision for ${name}; update Composition.ts manually.`);
						found = true;
					}
			} else if (
				(ts.isClassDeclaration(statement) ||
					ts.isFunctionDeclaration(statement) ||
					ts.isInterfaceDeclaration(statement) ||
					ts.isTypeAliasDeclaration(statement) ||
					ts.isEnumDeclaration(statement)) &&
				statement.name?.text === name
			) {
				throw new Error(`Declaration collision for ${name}.`);
			} else if (ts.isVariableStatement(statement) && statement.declarationList.declarations.some((d) => d.name.getText(source) === name)) {
				throw new Error(`Declaration collision for ${name}.`);
			}
		}
		if (!found) missing.push(`import { ${importName} } from '${from}';`);
	}
	const declaration = source.statements
		.filter(ts.isVariableStatement)
		.flatMap((s) => [...s.declarationList.declarations])
		.find((d) => d.name.getText(source) === `${context}Context`);
	if (
		!exported(source, context + 'Context') ||
		!declaration?.initializer ||
		!ts.isNewExpression(declaration.initializer) ||
		declaration.initializer.expression.getText(source) !== 'CompositionRoot'
	)
		throw new Error('Expected an exported Context = new CompositionRoot({...}); update Composition.ts manually.');
	const config = declaration.initializer.arguments?.[0];
	if (!config || !ts.isObjectLiteralExpression(config) || config.properties.some((p) => ts.isSpreadAssignment(p) || !propertyName(p)))
		throw new Error('Composition configuration is not a static object; manual wiring required.');
	const getProperty = (object: ts.ObjectLiteralExpression, name: string) => {
		const matches = object.properties.filter((p) => propertyName(p) === name);
		if (matches.length > 1) throw new Error(`Duplicate ${name} in Composition.ts.`);
		return matches[0];
	};
	const append = (object: ts.ObjectLiteralExpression, text: string) => {
		const last = object.properties.at(-1);
		const position = last?.end ?? object.getStart(source) + 1;
		edits.push({ start: position, end: position, text: (last ? ',' : '') + '\n ' + text });
		// Existing trailing comma belongs to the newly appended property.
	};
	const register = getProperty(config, 'register');
	if (!register || !ts.isPropertyAssignment(register)) throw new Error('Manual register method; automatic edit refused.');
	const fn = unwrap(register.initializer);
	if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) throw new Error('register must be an inline function.');
	let result: ts.Expression | undefined;
	if (ts.isBlock(fn.body)) {
		const returns = fn.body.statements.filter(ts.isReturnStatement);
		if (
			returns.length !== 1 ||
			fn.body.statements.some((s) => !ts.isReturnStatement(s) && !ts.isVariableStatement(s) && !ts.isExpressionStatement(s))
		)
			throw new Error('Branching register body requires manual wiring.');
		result = returns[0]?.expression;
	} else result = fn.body;
	result = result && unwrap(result);
	if (!result || !ts.isObjectLiteralExpression(result) || result.properties.some((p) => ts.isSpreadAssignment(p) || !propertyName(p)))
		throw new Error('register must return a static service object.');
	const existing = getProperty(result, meta.useCasesClassName);
	if (existing) {
		if (existing.getText(source).replace(/\s/g, '') !== registration.replace(/\s/g, ''))
			throw new Error(`Service ${meta.useCasesClassName} already exists; it was not overwritten.`);
	}
	const depends = getProperty(config, 'dependsOn');
	if (depends) {
		if (
			!ts.isPropertyAssignment(depends) ||
			!ts.isObjectLiteralExpression(depends.initializer) ||
			depends.initializer.properties.some((p) => ts.isSpreadAssignment(p) || !propertyName(p))
		)
			throw new Error('Dynamic dependsOn requires manual wiring.');
		const http = getProperty(depends.initializer, providerBinding);
		if (!http) append(depends.initializer, providerBinding);
		else if (
			!ts.isShorthandPropertyAssignment(http) &&
			!(ts.isPropertyAssignment(http) && http.initializer.getText(source) === providerBinding)
		)
			throw new Error('HttpProvider dependency has custom wiring; automatic edit refused.');
	} else append(config, `dependsOn: { ${providerBinding} }`);

	const reserved = new Set([meta.className, meta.useCasesClassName]);
	const bindingNames = (name: ts.BindingName): string[] =>
		ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((e) => (ts.isBindingElement(e) ? bindingNames(e.name) : []));
	for (const p of fn.parameters)
		if (bindingNames(p.name).some((n) => reserved.has(n))) throw new Error('register dependency shadows a generated constructor.');
	if (ts.isBlock(fn.body))
		for (const statement of fn.body.statements) {
			if (
				ts.isVariableStatement(statement) &&
				statement.declarationList.declarations.some((d) => bindingNames(d.name).some((n) => reserved.has(n) || n === providerBinding))
			)
				throw new Error('register local binding shadows an injected dependency; manual wiring required.');
		}
	const parameter = fn.parameters[0];
	if (!parameter) {
		edits.push({ start: fn.parameters.pos, end: fn.parameters.pos, text: `{ ${providerBinding} }` });
	} else {
		if (!ts.isObjectBindingPattern(parameter.name) || parameter.initializer || parameter.name.elements.some((e) => e.dotDotDotToken))
			throw new Error('register dependencies require manual wiring.');
		const binding = parameter.name.elements.find((e) => (e.propertyName ?? e.name).getText(source) === providerBinding);
		if (binding && (binding.name.getText(source) !== providerBinding || binding.initializer))
			throw new Error('Renamed HttpProvider requires manual wiring.');
		if (!binding) {
			const last = parameter.name.elements.at(-1);
			const position = last?.end ?? parameter.name.getStart(source) + 1;
			edits.push({ start: position, end: position, text: (last ? ',' : '') + ` ${providerBinding}` });
		}
	}

	if (!existing) append(result, registration);
	if (missing.length) edits.push({ start: 0, end: 0, text: missing.join('\n') + '\n' });
	return edits.sort((a, b) => b.start - a.start).reduce((text, e) => text.slice(0, e.start) + e.text + text.slice(e.end), content);
}

export function httpProviderHasDatasource(content: string, datasource: string): boolean {
	const source = ts.createSourceFile('HttpProvider.ts', content, ts.ScriptTarget.Latest, true);
	const declaration = source.statements
		.filter(ts.isVariableStatement)
		.flatMap((s) => [...s.declarationList.declarations])
		.find((d) => d.name.getText(source) === 'HttpProvider');
	if (
		!exported(source, 'HttpProvider') ||
		!declaration?.initializer ||
		!(ts.isNewExpression(declaration.initializer) || ts.isCallExpression(declaration.initializer))
	)
		return false;
	const config = declaration.initializer.arguments?.find(ts.isObjectLiteralExpression);
	if (!config) return false;
	const register = config.properties.find((p) => propertyName(p) === 'register');
	if (!register || !ts.isPropertyAssignment(register)) return false;
	const fn = unwrap(register.initializer);
	if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false;
	let value: ts.Expression | undefined;
	if (ts.isBlock(fn.body)) {
		const returns = fn.body.statements.filter(ts.isReturnStatement);
		if (returns.length !== 1) return false;
		value = returns[0]?.expression;
	} else value = fn.body;
	value = value && unwrap(value);
	return !!value && ts.isObjectLiteralExpression(value) && value.properties.some((p) => propertyName(p) === datasource);
}

export async function assertHttpProvider(input: Pick<CompositionRegistration, 'datasource'>): Promise<void> {
	const provider = path.join(httpSourcePath(input.datasource), 'HttpProvider.ts');

	let providerText: string;
	try {
		providerText = await fs.readFile(provider, 'utf8');
	} catch {
		throw new Error('Create the datasource HttpProvider.ts with core datasource before automatic composition wiring.');
	}
	if (!httpProviderHasDatasource(providerText, input.datasource))
		throw new Error(
			'HttpProvider does not statically register ' + input.datasource + '. Register the datasource manually before composition wiring.'
		);
}

export async function planComposition(input: CompositionRegistration) {
	await assertHttpProvider(input);
	const file = path.join(getContextPath(input.context), 'Composition.ts');
	let content: string | null = null;
	try {
		content = await fs.readFile(file, 'utf8');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}
	const next = mergeComposition(content ?? '', input);
	return () => applyChanges([{ file, original: content, updated: next }]);
}
export async function wireComposition(input: CompositionRegistration) {
	const apply = await planComposition(input);
	await apply();
}

export async function prepareComposition(input: CompositionRegistration): Promise<boolean> {
	const { automatic } = await prompts({ type: 'confirm', name: 'automatic', message: 'Wire Composition.ts automatically?', initial: true });
	if (automatic === undefined) return false;
	if (automatic) {
		try {
			await wireComposition(input);
			return true;
		} catch (error) {
			console.warn((error as Error).message);
		}
	}
	printApplicationProviderWiring(input.context, input.repository, input.datasource, input.aggregate);
	const { ready } = await prompts({
		type: 'confirm',
		name: 'ready',
		message: 'Composition wired manually? Continue to presenter?',
		initial: false
	});
	return ready === true;
}
export const printApplicationProviderWiring = (context: string, repository: string, datasource: string, aggregate = context): void => {
	const meta = getRepositoryMeta(repository);
	console.log(`Wire #contexts/${context}/Composition.ts:
import { HttpProvider as ${datasource.replace(/Datasource$/, '')}HttpProvider } from '${httpSourceImport(datasource)}';
import { ${meta.className} } from '#contexts/${context}/${aggregate}/Infrastructure/Repositories/${meta.className}';
import { ${meta.useCasesClassName} } from '#contexts/${context}/${aggregate}/Application/UseCases/${meta.useCasesClassName}';
// dependsOn: { ${datasource.replace(/Datasource$/, '')}HttpProvider }, register: ({ ${datasource.replace(/Datasource$/, '')}HttpProvider }) => ({
// ${meta.useCasesClassName}: () => new ${meta.useCasesClassName}(new ${meta.className}(${datasource.replace(/Datasource$/, '')}HttpProvider.${datasource}))
// })
`);
};
