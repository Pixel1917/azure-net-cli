import path from 'node:path';
import ts from 'typescript';
import { getDomainTypes, ensureDomainScaffold } from '../generate/domain/DomainStructure.js';
import { edit } from '../generate/repository/generateRepositoryMethod.js';
import {
	getRepositoryMeta,
	resolveDatasource,
	resolveDomainRootPath,
	resolveRepositoriesPath
} from '../generate/repository/RepositoryNames.js';
import { parseMethod, routeNames, type MethodInput } from '../generate/repository/RepositoryMethods.js';
import { buildRepositoryContent, methodTypes } from '../generate/repository/RepositoryTemplates.js';
import { discoverHttpSources } from '../utils/httpSources.js';
import { applyChanges, current, parseSource } from '../utils/fileChanges.js';
import { publicMethods, type Row, type Options } from './Inspect.js';

export const bindings = (text?: string): MethodInput[] => {
	const items = text ? JSON.parse(text) : [];
	if (
		!Array.isArray(items) ||
		items.some((m) => !m || typeof m.name !== 'string') ||
		new Set(items.map((m) => m.name)).size !== items.length
	)
		throw Error('Use a JSON array with unique method names');
	return items;
};
const bind = (row: Row, name: string, items: MethodInput[]) => {
	const input = items.find((m) => m.name === name);
	if (!input) throw Error('Provide --methods for ' + row.name + '.' + name);
	const { params: args, responseType } = row.methods.find((m) => m.name === name)!;
	const route = routeNames(input.route);
	if (
		!input.query &&
		!input.body &&
		['get', 'head', 'options'].includes(input.httpMethod) &&
		args.length === route.length + 1 &&
		args.at(-1)?.type.endsWith('Query') === false &&
		!['params', 'query'].includes(args.at(-1)!.name)
	)
		throw Error('Specify query type explicitly or use a named path parameter for ' + name);
	const params: NonNullable<MethodInput['params']> = Object.create(null);
	for (const [index, key] of route.entries()) {
		const arg = args[index];
		if (!arg || arg.name !== key || !(arg.type === 'string' || arg.type === 'number'))
			throw Error('Check route parameter ' + key + ' in ' + name);
		params[key] = arg.type;
	}
	const rest = args.slice(route.length);
	const query =
		rest[0] && (input.query || /^(params|query)$/.test(rest[0].name) || /Query$/.test(rest[0].type)) ? rest.shift()?.type : undefined;
	const body = rest.shift()?.type;
	if (
		rest.length ||
		args.some((a) => a.name.endsWith('?')) ||
		input.pathParam ||
		input.params ||
		(input.response && input.response !== responseType) ||
		(input.query && input.query !== query) ||
		(input.body && input.body !== body)
	)
		throw Error('Mapping does not match ' + name);
	return parseMethod({
		name,
		httpMethod: input.httpMethod,
		route: input.route,
		response: responseType,
		responseFormat: input.responseFormat,
		params,
		query,
		body
	});
};
export const syncRepo = async (row: Row, opts: Options) => {
	if (row.repository && !row.missingMethods.length) return;
	const items = bindings(opts.methods);
	const methods = row.missingMethods.map((name) => bind(row, name, items));
	const { context, aggregate } = row;
	const meta = getRepositoryMeta(row.name);
	const domain = resolveDomainRootPath(context, aggregate);
	const types = await getDomainTypes(context, aggregate);
	const alias = '#contexts/' + context + '/' + aggregate + '/Domain';
	if (!row.repository) {
		const choices = opts.datasource ? [opts.datasource] : await discoverHttpSources(true);
		if (choices.length !== 1) throw Error('Select one HTTP datasource with --datasource');
		const datasource = await resolveDatasource(choices[0]!);
		const updated = buildRepositoryContent({
			meta,
			contextAlias: '#contexts/' + context,
			domainName: aggregate,
			datasource,
			methods,
			domainTypes: types
		});
		await applyChanges([{ file: path.join(resolveRepositoriesPath(context, aggregate), row.name + '.ts'), original: null, updated }]);
		return;
	}
	const source = parseSource(row.repository, (await current(row.repository))!);
	const cls = source.statements.filter(ts.isClassDeclaration).find((n) => n.name?.text === row.name)!;
	if (
		!cls.members
			.filter(ts.isConstructorDeclaration)
			.some((c) => c.parameters.some((p) => p.name.getText() === 'datasource' && ts.isParameterPropertyDeclaration(p, c)))
	)
		throw Error('Expected a datasource parameter property in ' + row.name);
	for (const method of methods)
		await applyChanges([await edit(row.repository, row.name, false, method, methodTypes([method], types), domain, alias)]);
};

export const createPort = async (row: Row) => {
	if (row.port || !row.repository) throw Error('Expected a repository without a port: ' + row.name);
	const { context, aggregate } = row;
	const repo = parseSource(row.repository, (await current(row.repository))!);
	const cls = repo.statements.filter(ts.isClassDeclaration).find((n) => n.name?.text === row.name)!;
	const methods = publicMethods(cls);
	if (
		cls.members.some(
			(m) => ts.isPropertyDeclaration(m) && m.initializer && (ts.isArrowFunction(m.initializer) || ts.isFunctionExpression(m.initializer))
		)
	)
		throw Error('Function properties require manual contract review');
	if (
		!methods.length ||
		cls.typeParameters ||
		cls.heritageClauses?.some((h) => h.token === ts.SyntaxKind.ExtendsKeyword) ||
		new Set(methods.map((m) => m.name.getText())).size !== methods.length
	)
		throw Error('Expected a simple class with public methods');
	const types = await getDomainTypes(context, aggregate);
	const signatures = methods.map((m) => {
		if (
			!m.type ||
			!ts.isTypeReferenceNode(m.type) ||
			m.type.typeName.getText() !== 'Promise' ||
			m.type.typeArguments?.length !== 1 ||
			m.typeParameters ||
			m.parameters.some((p) => !p.type || !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken) ||
			cls.members.filter((n) => n.name?.getText() === m.name.getText()).length !== 1
		)
			throw Error('Declare explicit parameter types and Promise<T> for ' + m.name.getText());
		return '\t' + m.name.getText() + '(' + m.parameters.map((p) => p.getText()).join(', ') + '): ' + m.type.getText() + ';';
	});
	const name = 'I' + row.name;
	const content = 'export interface ' + name + ' {\n' + signatures.join('\n') + '\n}\n';
	const source = parseSource('Port.ts', content);
	const used = new Set<string>();
	const visit = (node: ts.Node) => {
		if (ts.isTypeReferenceNode(node)) used.add(node.typeName.getText());
		if (
			ts.isImportTypeNode(node) ||
			ts.isTypeQueryNode(node) ||
			node.kind === ts.SyntaxKind.ThisType ||
			node.kind === ts.SyntaxKind.AnyKeyword
		)
			throw Error('Unsupported port type: ' + node.getText());
		ts.forEachChild(node, visit);
	};
	visit(source);
	const imports: string[] = [];
	for (const id of used) {
		const matches = types.filter((t) => t.name === id);
		if (
			!matches.length &&
			/^(Promise|Date|Blob|File|FormData|ArrayBuffer|Array|ReadonlyArray|Record|Partial|Pick|Omit|Readonly|Required)$/.test(id)
		)
			continue;
		if (matches.length !== 1 || matches[0]!.layer === 'Ports') throw Error('Expected one domain type: ' + id);
		const t = matches[0]!;
		imports.push('import type { ' + id + " } from '../" + t.layer + '/' + t.fileName + "';");
	}
	const file = path.join(resolveDomainRootPath(context, aggregate), 'Ports', row.name + '.ts');
	await applyChanges([{ file, original: null, updated: (imports.length ? imports.join('\n') + '\n\n' : '') + content }]);
	await ensureDomainScaffold(context, aggregate, ['Ports/' + row.name]);
};
