import prompts from 'prompts';
import { toCamelCase } from '../../utils/contextUtils.js';
import { domainArtifact, type DomainType } from '../domain/DomainNames.js';
import { formats, HTTP_METHODS, parseMethod, routeNames, type MethodInput } from './RepositoryMethods.js';

type Artifact = ReturnType<typeof domainArtifact>;
const ask = async (question: prompts.PromptObject) => {
	const result = await prompts(question);
	return result.value;
};
const choose = (message: string, items: string[]) =>
	ask({ type: 'select', name: 'value', message, choices: items.map((value) => ({ title: value, value })) });
const text = (message: string, initial?: string) => ask({ type: 'text', name: 'value', message, initial });
export const promptMethod = async (types: DomainType[], pending: Artifact[]) => {
	const raw = await text('Method name:');
	if (!raw) return;
	const name = toCamelCase(raw);
	const httpMethod = await choose('HTTP method:', HTTP_METHODS);
	if (!httpMethod) return;
	const route = await text('Path, e.g. /users/{id}:', '/');
	if (!route) return;
	const params: NonNullable<MethodInput['params']> = Object.create(null);
	for (const key of routeNames(route)) {
		const type = await choose(key + ' type:', ['string', 'number']);
		if (!type) return;
		params[key] = type;
	}
	const pick = async (category: 'Resources' | 'Commands' | 'Queries') => {
		const entries = types
			.filter((t) => (category === 'Resources' ? t.layer === 'Resources' : t.layer === 'DTO' && t.fileName.startsWith(category + '/')))
			.map((t) => t.name);
		const items =
			category === 'Resources'
				? [...entries, ...entries.map((n) => n + '[]'), 'void', 'string', 'number', 'boolean', 'unknown', 'Blob', 'ArrayBuffer', 'Raw text']
				: ['None', ...entries, ...(category === 'Commands' ? ['FormData'] : [])];
		const value = await choose(category, [...items, 'Create new', 'Custom type']);
		if (value === 'Custom type') return (await text('Type:')) || undefined;
		if (value !== 'Create new') return value;
		const input = await text('Name:');
		if (!input) return;
		const artifact = domainArtifact(category, input);
		if (types.some((t) => t.name === artifact.name)) throw new Error('Duplicate type: ' + artifact.name);
		pending.push(artifact);
		types.push(artifact);
		return artifact.name;
	};
	const response = await pick('Resources');
	if (!response) return;
	const query = await pick('Queries');
	if (!query) return;
	const body = ['get', 'head', 'options'].includes(httpMethod) ? 'None' : await pick('Commands');
	if (!body) return;
	const format = response === 'Raw text' ? 'text' : response === 'Blob' ? 'blob' : response === 'ArrayBuffer' ? 'arrayBuffer' : 'json';
	return parseMethod({
		name,
		httpMethod,
		route,
		params,
		responseFormat: format,
		response: format === 'json' ? response : formats[format],
		query: query === 'None' ? undefined : query,
		body: body === 'None' ? undefined : body
	});
};
