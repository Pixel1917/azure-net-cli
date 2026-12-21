import fs from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';
import { evaluateConfig } from '../config/loadConfig.js';
import type { OpenApiConfig, OpenApiSource } from './index.js';
import { HTTP_METHODS } from '../generate/repository/RepositoryMethods.js';

export const configFile = 'azure-net.openapi.ts';
export const template = `import { defineOpenApiConfig } from '@azure-net/cli/openapi';

export default defineOpenApiConfig({
 sources: {
  api: {source: './openapi.json', datasource: 'ApiDatasource'}
 }
});
`;
async function config() {
	let source;
	try {
		source = await fs.readFile(configFile, 'utf8');
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
		throw Error('Provide --source <file or URL> or run openapi init.');
	}
	const cfg = (await evaluateConfig(
		path.resolve(configFile),
		source,
		'@azure-net/cli/openapi',
		new URL('./index.js', import.meta.url)
	)) as OpenApiConfig;
	return cfg;
}
export const listSources = async () => Object.keys((await config()).sources);
export async function resolveSource(input?: string): Promise<OpenApiSource & { key?: string }> {
	if (input && (/^https?:\/\//i.test(input) || /[/\\]|\.(json|ya?ml)$/i.test(input))) return { source: input };
	const cfg = await config();
	const keys = Object.keys(cfg.sources);
	const key = input ?? (keys.length === 1 ? keys[0] : undefined);
	if (!key || !Object.hasOwn(cfg.sources, key)) throw Error('Choose --source: ' + keys.join(', '));
	const selected = cfg.sources[key]!;
	if (typeof selected.source !== 'string' || !selected.source) throw Error('Invalid source: ' + key);
	return { ...selected, key };
}

const limit = 16 * 1024 * 1024;
async function load({ source, tokenEnv }: OpenApiSource) {
	if (!/^https?:\/\//i.test(source)) {
		if ((await fs.stat(source)).size > limit) throw Error('Specification exceeds 16 MiB');
		return fs.readFile(source, 'utf8');
	}
	const url = new URL(source);
	if (url.username || url.password) throw Error('Use tokenEnv instead of credentials in URL.');
	const headers = new Headers();
	if (tokenEnv) {
		if (url.protocol !== 'https:') throw Error('Bearer tokens require HTTPS.');
		const token = process.env[tokenEnv];
		if (!token) throw Error('Missing token environment variable: ' + tokenEnv);
		headers.set('Authorization', 'Bearer ' + token);
	}
	const response = await fetch(url, { headers, signal: AbortSignal.timeout(20000), redirect: 'error' });
	if (!response.ok || !response.body) throw Error('OpenAPI HTTP ' + response.status);
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of response.body) {
		size += chunk.length;
		if (size > limit) throw Error('Specification exceeds 16 MiB');
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString('utf8');
}
export type Schema = {
	$ref?: string;
	type?: string | string[];
	properties?: Record<string, Schema>;
	required?: string[];
	items?: Schema;
	additionalProperties?: Schema | boolean;
	nullable?: boolean;
	format?: string;
	enum?: (string | number | boolean | null)[];
	allOf?: Schema[];
	oneOf?: Schema[];
	anyOf?: Schema[];
	readOnly?: boolean;
	writeOnly?: boolean;
	minLength?: number;
	maxLength?: number;
	minimum?: number;
	maximum?: number;
	pattern?: string;
};
type Parameter = { $ref?: string; name: string; in: string; required?: boolean; schema?: Schema };
type Body = { $ref?: string; content?: Record<string, { schema?: Schema }> };
type Endpoint = { operationId?: string; tags?: string[]; parameters?: Parameter[]; requestBody?: Body; responses: Record<string, Body> };
type Spec = {
	openapi: string;
	paths: Record<string, Record<string, Endpoint> & { parameters?: Parameter[]; $ref?: string }>;
	components?: { schemas?: Record<string, Schema> };
};
export type Operation = { id: string; route: string; method: string; tag: string; endpoint: Endpoint; parameters: Parameter[] };
export class Document {
	readonly operations: Operation[] = [];
	constructor(readonly raw: Spec) {
		if (!/^3\.[01]\./.test(raw?.openapi) || !raw.paths || typeof raw.paths !== 'object')
			throw Error('Expected OpenAPI 3.0 or 3.1 with paths.');
		for (const [route, value] of Object.entries(raw.paths)) {
			const item = this.resolve(value);
			for (const method of HTTP_METHODS) {
				const endpoint = item[method];
				if (!endpoint) continue;
				const params = new Map<string, Parameter>();
				for (const input of [...(item.parameters ?? []), ...(endpoint.parameters ?? [])]) {
					const p = this.resolve(input);
					params.set(p.in + ':' + p.name, p);
				}
				this.operations.push({
					id: method.toUpperCase() + ' ' + route,
					route,
					method,
					endpoint,
					tag: endpoint.tags?.[0] ?? 'Other',
					parameters: [...params.values()]
				});
			}
		}
	}
	resolve<T extends { $ref?: string }>(node: T): T {
		const seen = new Set<string>();
		while (node?.$ref) {
			const ref = node.$ref;
			if (!ref.startsWith('#/')) throw Error('Bundle external references before importing: ' + ref);
			if (seen.has(ref) || seen.size > 64) throw Error('Cyclic reference: ' + ref);
			seen.add(ref);
			let current: unknown = this.raw;
			for (const key of decodeURIComponent(ref.slice(2))
				.split('/')
				.map((k) => k.replaceAll('~1', '/').replaceAll('~0', '~'))) {
				if (!current || typeof current !== 'object' || !Object.hasOwn(current, key)) throw Error('Missing reference: ' + ref);
				current = (current as Record<string, unknown>)[key];
			}
			if (!current || typeof current !== 'object') throw Error('Invalid reference: ' + ref);
			const rest = { ...node };
			delete rest.$ref;
			node = { ...current, ...rest } as T;
		}
		return node;
	}
	response(op: Operation) {
		const responses = op.endpoint.responses ?? {};
		const code = Object.keys(responses)
			.sort()
			.find((c) => /^2(\d\d|XX)$/.test(c));
		const content = this.resolve(responses[code ?? 'default'] ?? {}).content ?? {};
		const media = Object.keys(content).find((k) => /[/+]json(?:;|$)/i.test(k)) ?? Object.keys(content)[0];
		return { code, media, schema: media ? content[media]?.schema : undefined };
	}
	find(id: string) {
		const hits = this.operations.filter((o) => o.id === id || o.endpoint.operationId === id);
		if (hits.length !== 1) throw Error('Unknown or ambiguous operation: ' + id);
		return hits[0]!;
	}
}
export async function readDocument(source: OpenApiSource) {
	const text = (await load(source)).replace(/^\uFEFF/, '');
	return new Document(text.trimStart().startsWith('{') ? JSON.parse(text) : parse(text, { maxAliasCount: 30, merge: false }));
}
