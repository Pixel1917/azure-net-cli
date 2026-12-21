import type { FeatureType } from '../generate/feature/generateFeature.js';
import type { MethodInput } from '../generate/repository/RepositoryMethods.js';
import type { OpenApiSource } from './index.js';
import { Document, type Schema, type Operation } from './Document.js';

export interface Selection {
	context: string;
	aggregate: string;
	name: string;
	datasource: string;
	operations: string[];
	presenter: boolean;
	validators: boolean;
	composition: boolean;
	scope?: string;
	boundary?: string;
	tag?: string;
}
const pascal = (name: string) => {
	const value = name.replace(/[^A-Za-z0-9]+(.)?/g, (_, s: string) => s?.toUpperCase() ?? '').replace(/^./, (s) => s.toUpperCase());
	if (!/^[A-Z][a-zA-Z0-9]*$/.test(value)) throw Error('Unsupported name: ' + name);
	return value;
};
const suffix = (value: string, end: string) => (value.endsWith(end) ? value : value + end);
const refName = (s: Schema) => s.$ref?.split('/').pop();
const baseType = (s: Schema) => (Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type);
const defaults: Record<string, string> = { post: 'create', put: 'update', patch: 'patch', delete: 'destroy' };
const shape = (doc: Document, node: Schema, depth = 0): Schema => {
	if (depth > 32) throw Error('Cyclic allOf or excessive nesting');
	const s = doc.resolve(node);
	if (!s.allOf) return s;
	const props: Record<string, Schema> = Object.create(null);
	const required = new Set<string>();
	for (const part of [...s.allOf.map((value) => shape(doc, value, depth + 1)), s]) {
		if (part.type && baseType(part) !== 'object') throw Error('Only object allOf is supported.');
		for (const [key, value] of Object.entries(part.properties ?? {})) {
			if (props[key] && JSON.stringify(props[key]) !== JSON.stringify(value)) throw Error('Conflicting allOf field ' + key);
			props[key] = value;
		}
		for (const key of part.required ?? []) required.add(key);
	}
	return { ...s, allOf: undefined, type: 'object', properties: props, required: [...required] };
};
function checks(s: Schema) {
	const result: string[] = [];
	if (baseType(s) === 'integer') result.push('r.integer()');
	const format = new Map([
		['email', 'email'],
		['uuid', 'uuid'],
		['uri', 'url'],
		['date', 'isoDate'],
		['date-time', 'isoDateTime']
	]).get(s.format ?? '');
	if (format) result.push('r.' + format + '()');
	for (const [prop, rule] of [
		['minimum', 'min'],
		['maximum', 'max'],
		['minLength', 'minLength'],
		['maxLength', 'maxLength']
	] as const) {
		const n = s[prop];
		if (n !== undefined) {
			if (!Number.isFinite(n)) throw Error('Invalid ' + prop);
			result.push('r.' + rule + '(' + n + ')');
		}
	}
	if (s.pattern) {
		new RegExp(s.pattern, 'u');
		result.push('r.matches(new RegExp(' + JSON.stringify(s.pattern) + ', "u"))');
	}
	return result;
}
export function mapFeature(doc: Document, source: OpenApiSource, selection: Selection) {
	const types = new Map<string, FeatureType>();
	const origins = new Map<string, string>();
	const enums = new Map<string, string>();
	const constraints: Record<string, string[]> = Object.create(null);
	const warnings = new Set<string>();
	const active = new Map<string, string>();
	const render = (input: Schema, hint: string, command: boolean, depth = 0): string => {
		if (depth > 48) throw Error('Excessive schema nesting: ' + hint);
		const s = shape(doc, input);
		const kind = baseType(s);
		const ref = refName(input);
		const nullable = s.nullable || (Array.isArray(s.type) && s.type.includes('null')) || s.enum?.includes(null);
		const values = s.enum?.filter((v) => v !== null);
		const union = s.oneOf ?? s.anyOf;
		let result: string;
		if (values?.length && values.every((v) => typeof v === 'string' || typeof v === 'number')) {
			const name = suffix(pascal(ref ?? hint), 'Enum');
			const used = new Set<string>();
			const members = values.map((v, i) => {
				const label =
					typeof v === 'string' && /^[a-zA-Z]/.test(v)
						? pascal(v)
						: 'Value' + (typeof v === 'number' ? String(v).replace('-', 'Minus').replace('.', 'Point') : i);
				if (used.has(label)) throw Error('Duplicate enum key ' + label);
				used.add(label);
				return label + ' = ' + JSON.stringify(v);
			});
			const text = 'export enum ' + name + ' {\n' + members.join(',\n') + '\n}\n';
			if (enums.has(name) && enums.get(name) !== text) throw Error('Conflicting enum ' + name);
			enums.set(name, text);
			result = name;
		} else if (union) {
			if (s.oneOf) warnings.add(hint + ': oneOf is a TypeScript union; verify exclusivity manually.');
			result = union.map((v, i) => render(v, hint + 'Variant' + i, command, depth + 1)).join(' | ');
		} else if (Array.isArray(s.type) && s.type.filter((t) => t !== 'null').length > 1) {
			result = s.type.map((t) => render({ ...s, type: t }, hint, command, depth + 1)).join(' | ');
		} else if (kind === 'array') {
			const item = render(s.items ?? {}, hint, command, depth + 1);
			result = item.includes(' | ') ? '(' + item + ')[]' : item + '[]';
		} else if (s.properties) {
			const key = (command ? 'in' : 'out') + input.$ref;
			if (input.$ref && active.has(key)) result = active.get(key)!;
			else {
				const stem = pascal(ref ?? hint)
					.replace(/^I(?=[A-Z])/, '')
					.replace(/Dto$/i, '');
				const end = command ? 'Command' : 'Resource';
				const name = 'I' + suffix(stem, end);
				result = name;
				register(name, s, command ? 'DTO' : 'Resources', command, depth, key, input.$ref);
			}
		} else if (kind === 'object' || s.additionalProperties) {
			result =
				'Record<string, ' +
				(typeof s.additionalProperties === 'object' ? render(s.additionalProperties, hint + 'Value', command, depth + 1) : 'unknown') +
				'>';
		} else if (kind === 'string') result = s.format === 'binary' ? (command ? 'File' : 'Blob') : 'string';
		else if (kind === 'integer' || kind === 'number') result = 'number';
		else if (kind === 'boolean' || kind === 'null') result = kind;
		else {
			result = 'unknown';
			warnings.add(hint + ': missing or unsupported schema.');
		}
		return nullable && !['null', 'unknown'].includes(result) && !result.split(' | ').includes('null') ? result + ' | null' : result;
	};
	function register(name: string, s: Schema, layer: FeatureType['layer'], command: boolean, depth: number, key?: string, ref?: string) {
		const origin = ref ?? JSON.stringify(s);
		if (origins.has(name)) {
			if (origins.get(name) !== origin) throw Error('Conflicting schemas for ' + name);
			return;
		}
		origins.set(name, origin);
		if (key && ref) active.set(key, name);
		const fields: Record<string, string> = Object.create(null);
		types.set(name, { name, layer, fields });
		for (const [field, child] of Object.entries(s.properties ?? {})) {
			if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(field)) throw Error('Unsupported field name: ' + field);
			const item = doc.resolve(child);
			if (command ? item.readOnly : item.writeOnly) continue;
			fields[field + (s.required?.includes(field) ? '' : '?')] = render(child, name.slice(1) + pascal(field), command, depth + 1);
			const extra = command ? checks(item) : [];
			if (extra.length) constraints[name + '.' + field] = extra;
		}
		if (key && ref) active.delete(key);
	}
	const methods: MethodInput[] = [];
	const used = new Set<string>();
	for (const id of selection.operations) {
		const op: Operation = doc.find(id);
		const { endpoint, method, route, parameters } = op;
		const override = source.operations?.[op.id];
		const fallback = method === 'get' ? (route.endsWith('}') ? 'resource' : 'collection') : (defaults[method] ?? method);
		const tail = route
			.split('/')
			.filter((p) => p && !p.startsWith('{'))
			.at(-1);
		const action =
			method === 'post' &&
			tail &&
			/^(login|logout|register|refresh|publish|archive|activate|deactivate|reset-password|forgot-password)$/.test(tail)
				? tail
				: fallback;
		const opName = override?.name ?? endpoint.operationId ?? (used.has(action) ? method + '-' + route : action);
		const stem = pascal(opName);
		const name = stem.charAt(0).toLowerCase() + stem.slice(1);
		if (used.has(name)) throw Error('Duplicate method ' + name + '. Set operations["' + op.id + '"].name in ' + 'azure-net.openapi.ts');
		used.add(name);
		const m: MethodInput = { name, httpMethod: method, route, params: {} };
		const query: Record<string, Schema> = Object.create(null);
		const required: string[] = [];
		for (const p of parameters) {
			const schema = doc.resolve(p.schema ?? {});
			if (p.in === 'path') {
				if (!/^[A-Za-z][\w]*$/.test(p.name)) throw Error('Unsupported path parameter: ' + p.name);
				m.params![p.name] = ['integer', 'number'].includes(baseType(schema) ?? '') ? 'number' : 'string';
			} else if (p.in === 'query') {
				query[p.name] = p.schema ?? {};
				if (p.required) required.push(p.name);
			} else warnings.add(op.id + ': configure ' + p.in + ' ' + p.name + ' in the datasource.');
		}
		if (Object.keys(query).length) {
			m.query = 'I' + selection.name + stem + 'Query';
			register(m.query, { properties: query, required }, 'DTO', true, 0);
		}
		if (endpoint.requestBody) {
			const content = doc.resolve(endpoint.requestBody).content ?? {};
			const media = Object.keys(content).find((k) => /[/+]json(?:;|$)/i.test(k));
			if (media && content[media]?.schema) m.body = render(content[media].schema, stem + selection.name, true);
			else if (content['multipart/form-data']) {
				m.body = 'FormData';
				warnings.add(op.id + ': supply multipart FormData directly.');
			} else throw Error('Unsupported request body: ' + id);
		}
		const { schema, media, code } = doc.response(op);
		if (override?.responseSchema) {
			m.response = render({ $ref: '#/components/schemas/' + override.responseSchema }, selection.name, false);
		} else if (code === '204' || code === '205' || method === 'head') m.response = 'void';
		else if (media?.startsWith('text/plain')) m.responseFormat = 'text';
		else if (
			media &&
			(media === 'application/octet-stream' ||
				media.startsWith('image/') ||
				media === 'application/pdf' ||
				(schema && doc.resolve(schema).format === 'binary'))
		)
			m.responseFormat = 'blob';
		else {
			let data = schema;
			if (data && source.response?.data) {
				for (const segment of source.response.data.split('.')) {
					data = shape(doc, data).properties?.[segment];
					if (!data) break;
				}
			}
			m.response = data ? render(data, selection.name, false) : 'unknown';
			if (!data) warnings.add(op.id + ': no response schema. Generated unknown; set responseSchema to override.');
		}
		methods.push(m);
	}
	return { methods, types: [...types.values()], enums: Object.fromEntries(enums), constraints, warnings: [...warnings] };
}
export type Plan = ReturnType<typeof mapFeature>;
