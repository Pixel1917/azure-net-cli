import ts from 'typescript';
import { assertArtifactName } from '../../utils/coreArtifacts.js';

export const HTTP_METHODS = ['get', 'post', 'put', 'delete', 'head', 'options', 'patch'];
export const formats = { blob: 'Blob', text: 'string', arrayBuffer: 'ArrayBuffer' } as const;
export type MethodInput = {
	name: string;
	httpMethod: string;
	route: string;
	response?: string;
	query?: string;
	body?: string;
	params?: Record<string, 'string' | 'number'>;
	pathParam?: 'string' | 'number';
	responseFormat?: 'json' | keyof typeof formats;
};
export type RepositoryMethod = {
	name: string;
	httpMethod: string;
	route: string;
	response: { type: string };
	queryType: { name: string } | null;
	bodyType: { name: string } | null;
	params: Record<string, 'string' | 'number'>;
	responseFormat?: MethodInput['responseFormat'];
};
export const validateExpression = (type: string) => {
	if (typeof type !== 'string' || !type.trim()) throw new Error('A non-empty type expression is required.');
	const source = ts.createSourceFile('Type.ts', 'type Check = ' + type + ';', ts.ScriptTarget.Latest, true);
	const node = source.statements[0];
	if (
		(source as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length ||
		source.statements.length !== 1 ||
		!node ||
		!ts.isTypeAliasDeclaration(node) ||
		node.type.getText(source) !== type.trim()
	)
		throw new Error('Invalid type expression: ' + type);
};
export const routeNames = (route: string) => {
	if (
		typeof route !== 'string' ||
		!route.startsWith('/') ||
		route.startsWith('//') ||
		/[{}]/.test(route.replace(/\{[a-zA-Z][a-zA-Z0-9_]*\}/g, '')) ||
		route.includes('${')
	)
		throw new Error('Invalid request path: ' + route);
	return [...new Set([...route.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))];
};
export const parseMethod = (m: MethodInput): RepositoryMethod => {
	if (
		!m ||
		typeof m.name !== 'string' ||
		!/^[a-zA-Z][a-zA-Z0-9]*$/.test(m.name) ||
		['prototype', 'then', 'datasource', 'useCases'].includes(m.name) ||
		Object.hasOwn(Object.prototype, m.name)
	)
		throw new Error('Invalid/duplicate method name.');
	if (!HTTP_METHODS.includes(m.httpMethod)) throw new Error('Invalid HTTP method.');
	if (m.body && ['get', 'head', 'options'].includes(m.httpMethod)) throw new Error('GET/HEAD/OPTIONS cannot carry a body.');
	const format = m.responseFormat ?? 'json';
	if (format !== 'json' && !Object.hasOwn(formats, format)) throw new Error('Invalid response format.');
	const type = format === 'json' ? m.response : formats[format];
	if (!type || (m.response !== undefined && type !== m.response)) throw new Error('Missing or incompatible response type.');
	for (const t of [type, m.query, m.body]) if (t !== undefined) validateExpression(t);
	if (m.pathParam !== undefined && (!['string', 'number'].includes(m.pathParam) || m.params || routeNames(m.route).length))
		throw new Error('Invalid pathParam. Use params for named paths.');
	const route = m.pathParam ? m.route.replace(/\/$/, '') + '/{id}' : m.route;
	const names = routeNames(route);
	const supplied = m.pathParam ? { id: m.pathParam } : (m.params ?? {});
	if (typeof supplied !== 'object' || Array.isArray(supplied) || Object.keys(supplied).some((k) => !names.includes(k)))
		throw new Error('Unknown route parameter.');
	const params: RepositoryMethod['params'] = {};
	for (const name of names) {
		assertArtifactName(name, ['http', 'query', 'params', 'command', 'encodeURIComponent', ...Object.getOwnPropertyNames(Object.prototype)]);
		const value = Object.hasOwn(supplied, name) ? supplied[name] : 'string';
		if (value !== 'string' && value !== 'number') throw new Error('Invalid path parameter type.');
		params[name] = value;
	}
	return {
		name: m.name,
		httpMethod: m.httpMethod,
		route,
		params,
		response: { type },
		responseFormat: format,
		queryType: m.query ? { name: m.query } : null,
		bodyType: m.body ? { name: m.body } : null
	};
};
const parameters = (m: RepositoryMethod) => {
	const args = Object.entries(m.params).map(([k, v]) => k + ': ' + v);
	if (m.queryType) args.push('params: ' + m.queryType.name);
	if (m.bodyType) args.push('command: ' + m.bodyType.name);
	return args.join(', ');
};
export const methodSignature = (m: RepositoryMethod) => `\t${m.name}(${parameters(m)}): Promise<${m.response.type}>;`;
export const buildRepositoryMethodCode = (m: RepositoryMethod) => {
	const route = m.route
		.replace(/\\/g, '\\\\')
		.replace(/`/g, '\\`')
		.replace(/\r/g, '\\r')
		.replace(/\n/g, '\\n')
		.replace(/\{(\w+)\}/g, (_, name) => '${encodeURIComponent(' + name + ')}');
	const raw = m.responseFormat && m.responseFormat !== 'json';
	const options: string[] = [];
	if (m.queryType) options.push('searchParams: ' + (raw ? 'this.datasource.query' : 'query') + '.toSearchParams(params)');
	if (m.bodyType) options.push(m.bodyType.name === 'FormData' ? 'body: command' : 'json: command');
	if (raw) options.push(`responseFormat: '${m.responseFormat}'`);
	const call = `http.${m.httpMethod}(\`${route}\`${options.length ? ', { ' + options.join(', ') + ' }' : ''})`;
	const request = raw ? call : `request<${m.response.type}>(({ http${m.queryType ? ', query' : ''} }) => ${call})`;
	return `\tasync ${m.name}(${parameters(m)}) {
		return this.datasource
			.${request}
			.then((res) => res.${raw ? 'data' : 'getData()'});
	}`;
};
