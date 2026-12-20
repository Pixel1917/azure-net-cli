import { applyChanges, current, type FileChange } from '../../utils/fileChanges.js';
import { collect, type Group } from './RouteTree.js';
import path from 'node:path';
import ts from 'typescript';

const quote = (value: string): string => `'${JSON.stringify(value).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'")}'`;
const relativeImport = (from: string, to: string): string => {
	const relative = path.posix.relative(path.posix.dirname(from), to).replace(/\.ts$/, '');
	return relative.startsWith('.') ? relative : './' + relative;
};
// Follow existing group imports so changing the output layout never duplicates old pages.
const registeredPages = async (entry: string) => {
	const pages = new Map<string, string | undefined>();
	const visited = new Set<string>();
	const visitFile = async (file: string): Promise<void> => {
		if (visited.has(file)) return;
		visited.add(file);
		const content = await current(file);
		if (content === null) return;
		const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
		const names = new Set<string>();
		for (const statement of source.statements) {
			if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
			const bindings = statement.importClause?.namedBindings;
			if (bindings && ts.isNamedImports(bindings) && !statement.importClause?.isTypeOnly) {
				for (const binding of bindings.elements)
					if (!binding.isTypeOnly && (binding.propertyName ?? binding.name).text === 'page') names.add(binding.name.text);
			}
			const specifier = statement.moduleSpecifier.text;
			if (
				specifier.startsWith('.') &&
				bindings &&
				ts.isNamedImports(bindings) &&
				bindings.elements.some((b) => (b.propertyName ?? b.name).text === 'routes')
			) {
				const target = path.resolve(path.dirname(file), specifier.replace(/\.(?:js|ts)$/, ''));
				await visitFile((await current(target + '.ts')) !== null ? target + '.ts' : path.join(target, 'index.ts'));
			}
		}
		const visit = (node: ts.Node): void => {
			if (
				ts.isCallExpression(node) &&
				ts.isIdentifier(node.expression) &&
				names.has(node.expression.text) &&
				node.arguments[0] &&
				ts.isStringLiteralLike(node.arguments[0])
			) {
				const options = node.arguments[1];
				const id =
					options && ts.isObjectLiteralExpression(options)
						? options.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(source).replace(/['"]/g, '') === 'routeId')
						: undefined;
				pages.set(
					node.arguments[0].text,
					id && ts.isPropertyAssignment(id) && ts.isStringLiteralLike(id.initializer) ? id.initializer.text : undefined
				);
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	};
	await visitFile(entry);
	return pages;
};

const updateGroup = (group: Group, registered: Map<string, string | undefined>, existing?: string): string => {
	for (const page of group.pages) {
		const previous = registered.get(page.path);
		if (previous && previous !== page.id)
			throw new Error(
				'Route ' + page.path + ' changed routeId from ' + previous + ' to ' + page.id + '. Review its group and access policy manually.'
			);
	}
	let content =
		existing ??
		`import { ${group.pages.some((p) => !registered.has(p.path)) ? 'page, ' : ''}group } from ${quote(relativeImport(group.file, 'Context.ts'))};\n\nexport const routes = group(${quote(group.path)}, {\n\tpages: []\n});\n`;
	const source = ts.createSourceFile(group.file, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
	const fail = (): never => {
		throw new Error(
			`Cannot safely update ${group.file}: keep an exported routes = group(..., { pages: [...] }) with a literal pages array. Existing files were not changed.`
		);
	};
	if ((source as ts.SourceFile & { parseDiagnostics: readonly unknown[] }).parseDiagnostics.length) fail();
	let array: ts.ArrayLiteralExpression | undefined;
	for (const statement of source.statements) {
		if (!ts.isVariableStatement(statement) || !statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
		for (const declaration of statement.declarationList.declarations) {
			if (
				!ts.isIdentifier(declaration.name) ||
				declaration.name.text !== 'routes' ||
				!declaration.initializer ||
				!ts.isCallExpression(declaration.initializer)
			)
				continue;
			const options = declaration.initializer.arguments[1];
			if (!options || !ts.isObjectLiteralExpression(options)) continue;
			if (options.properties.some(ts.isSpreadAssignment)) fail();
			for (const prop of options.properties) {
				if (
					ts.isPropertyAssignment(prop) &&
					prop.name.getText(source).replace(/['"]/g, '') === 'pages' &&
					ts.isArrayLiteralExpression(prop.initializer)
				)
					array = prop.initializer;
			}
		}
	}
	if (!array) return fail();
	const additions: string[] = [];
	const imports: string[] = [];
	const known = new Set(registered.keys());
	const visit = (node: ts.Node): void => {
		if (
			ts.isCallExpression(node) &&
			ts.isIdentifier(node.expression) &&
			node.expression.text === pageName &&
			node.arguments[0] &&
			ts.isStringLiteralLike(node.arguments[0])
		)
			known.add(node.arguments[0].text);
		ts.forEachChild(node, visit);
	};
	let pageName: string | undefined;
	for (const statement of source.statements) {
		if (
			!ts.isImportDeclaration(statement) ||
			!ts.isStringLiteral(statement.moduleSpecifier) ||
			statement.importClause?.isTypeOnly ||
			!['@azure-net/kit', '@azure-net/kit/client', relativeImport(group.file, 'Context.ts')].includes(
				statement.moduleSpecifier.text.replace(/\.(?:js|ts)$/, '')
			)
		)
			continue;
		const bindings = statement.importClause?.namedBindings;
		if (bindings && ts.isNamedImports(bindings))
			for (const binding of bindings.elements)
				if (!binding.isTypeOnly && (binding.propertyName ?? binding.name).text === 'page') pageName = binding.name.text;
	}
	source.statements.forEach(visit);
	const names = new Set<string>();
	const collectNames = (node: ts.Node): void => {
		if (ts.isIdentifier(node)) names.add(node.text);
		ts.forEachChild(node, collectNames);
	};
	collectNames(source);
	if (!pageName && group.pages.some((p) => !known.has(p.path))) {
		pageName = 'page';
		let suffix = 2;
		while (names.has(pageName)) pageName = 'routePage' + suffix++;
		imports.push(
			`import { ${pageName === 'page' ? 'page' : 'page as ' + pageName} } from ${quote(relativeImport(group.file, 'Context.ts'))};`
		);
	}
	for (const page of group.pages)
		if (!known.has(page.path)) additions.push(`${pageName}(${quote(page.path)}, { routeId: ${quote(page.id)} })`);
	for (const child of group.children) {
		const relative = relativeImport(group.file, child.file);
		let name: string | undefined;
		for (const statement of source.statements) {
			if (
				!ts.isImportDeclaration(statement) ||
				!ts.isStringLiteral(statement.moduleSpecifier) ||
				statement.moduleSpecifier.text.replace(/\.(?:js|ts)$/, '') !== relative.replace(/\.js$/, '')
			)
				continue;
			const bindings = statement.importClause?.namedBindings;
			if (bindings && ts.isNamedImports(bindings) && !statement.importClause?.isTypeOnly)
				name ??= bindings.elements.find((b) => !b.isTypeOnly && (b.propertyName ?? b.name).text === 'routes')?.name.text;
		}
		if (!name) {
			const base = 'Group' + child.file.split('/').slice(0, -1).join('') + 'Routes';
			name = base;
			let index = 2;
			while (names.has(name)) name = base + index++;
			names.add(name);
			imports.push(`import { routes as ${name} } from ${quote(relative)};`);
		}
		if (!array.elements.some((node) => ts.isIdentifier(node) && node.text === name)) additions.push(name);
	}
	if (!additions.length) return content;
	// Insert after the last AST element, before trailing comments. No printing or rewriting user code.
	const last = array.elements.at(-1);
	const position = last ? last.end : array.getStart(source) + 1;
	const comma = last ? ',' : '';
	const insertion = `${comma}\n\t\t${additions.join(',\n\t\t')}\n\t`;
	content = content.slice(0, position) + insertion + content.slice(position);
	return (imports.length ? imports.join('\n') + '\n' : '') + content;
};

export async function planRoutes(pending?: string[]): Promise<FileChange[]> {
	const tree = await collect(path.join(process.cwd(), 'src/routes'), pending);
	const output = path.join(process.cwd(), 'src/bootstrap/Routes');
	const registered = await registeredPages(path.join(output, 'Routes.ts'));
	const changes: FileChange[] = [];
	const create = async (file: string, updated: string) => {
		if ((await current(file)) === null) changes.push({ file, original: null, updated });
	};
	const plan = async (group: Group): Promise<void> => {
		const file = path.join(output, group.file);
		const existing = await current(file);
		const next = updateGroup(group, registered, existing ?? undefined);
		if (next !== existing) changes.push({ file, original: existing, updated: next });
		for (const child of group.children) await plan(child);
	};
	await plan(tree);
	const context = path.join(output, 'Context.ts');
	await create(
		context,
		`import { Router } from '@azure-net/kit/client';\n\nexport const provide = () => ({});\n\nexport const { page, group } = Router.withContext<ReturnType<typeof provide>>();\n`
	);
	const router = path.join(output, 'Router.ts');
	await create(
		router,
		`import { Router } from '@azure-net/kit/client';\nimport { provide } from './Context';\nimport { routes } from './Routes';\n\nexport const router = new Router([routes], { provide, unknownRoutes: 'deny' });\n`
	);
	const index = path.join(output, 'index.ts');
	await create(index, `export { router } from './Router';\nexport { routes } from './Routes';\n`);
	return changes;
}
export default async function generateRoutes() {
	const changes = await planRoutes();
	await applyChanges(changes);
	for (const { file } of changes) console.log('Updated: ' + path.relative(process.cwd(), file));
	console.log(
		changes.length
			? 'Routes added. Existing policies, Context.ts and Router.ts were preserved. Configure provide in Context.ts.'
			: 'Routes are up to date; no files changed.'
	);
}
