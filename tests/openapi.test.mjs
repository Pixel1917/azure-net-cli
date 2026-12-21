import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Document, readDocument } from '../dist/openapi/Document.js';
import { mapFeature } from '../dist/openapi/Mapping.js';

const ref = (name) => ({ $ref: '#/components/schemas/' + name });
const json = (schema) => ({ content: { 'application/json': { schema } } });
const response = (schema) => ({ 200: json(schema) });
const spec = () => ({
	openapi: '3.1.0',
	paths: {
		'/items': {
			get: {
				tags: ['Items'],
				parameters: [{ in: 'query', name: 'page', schema: { type: 'integer' } }],
				responses: response({ properties: { data: { type: 'array', items: ref('Item') } } })
			},
			post: { tags: ['Items'], requestBody: json(ref('CreateItemCommand')), responses: response({ properties: { data: ref('Item') } }) }
		},
		'/items/{id}': {
			parameters: [{ name: 'id', in: 'path', schema: { type: 'integer' } }],
			delete: { tags: ['Items'], responses: { 204: { description: 'No content' } } }
		},
		'/export': {
			get: {
				tags: ['Media'],
				responses: { 200: { content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } } }
			}
		},
		'/upload': {
			post: { tags: ['Media'], requestBody: { content: { 'multipart/form-data': { schema: { type: 'object' } } } }, responses: { 200: {} } }
		}
	},
	components: {
		schemas: {
			Status: { type: 'string', enum: ['active', 'inactive'] },
			Item: {
				allOf: [
					{ type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
					{ type: 'object', properties: { name: { type: ['string', 'null'] }, status: ref('Status') } }
				]
			},
			CreateItemCommand: {
				type: 'object',
				required: ['email'],
				properties: {
					email: { type: 'string', format: 'email', maxLength: 100 },
					sort_order: { type: 'integer', minimum: 0 },
					status: ref('Status'),
					internal: { type: 'string', readOnly: true }
				}
			}
		}
	}
});
const options = { source: 'api', response: { data: 'data' } };
const plan = (api, operations) => mapFeature(new Document(api), options, { operations, name: 'Item' });
test('3.1 envelopes, arrays, enums, allOf, nullability and constraints', () => {
	const p = plan(spec(), ['GET /items', 'POST /items', 'DELETE /items/{id}']);
	assert.deepEqual(
		p.methods.map((m) => m.response),
		['IItemResource[]', 'IItemResource', 'void']
	);
	assert.equal(p.methods[2].params.id, 'number');
	assert.equal(p.types.find((t) => t.name === 'IItemResource').fields['name?'], 'string | null');
	assert.match(p.enums.StatusEnum, /Active = "active"/);
	assert.deepEqual(p.constraints['ICreateItemCommand.email'], ['r.email()', 'r.maxLength(100)']);
	assert.ok(!Object.hasOwn(p.types.find((t) => t.name === 'ICreateItemCommand').fields, 'internal?'));
});
test('multipart, raw downloads and undocumented responses', () => {
	const p = plan(spec(), ['GET /export', 'POST /upload']);
	assert.equal(p.methods[0].responseFormat, 'blob');
	assert.equal(p.methods[1].body, 'FormData');
	assert.equal(p.methods[1].response, 'unknown');
	assert.equal(p.warnings.length, 2);
});
test('unsupported references and conflicting schemas fail explicitly', () => {
	for (const bad of [ref('Missing'), ref('Item'), { $ref: 'https://example.com/other.json' }]) {
		const api = spec();
		api.components.schemas.Item = bad;
		assert.throws(() => plan(api, ['GET /items']), /reference/i);
	}
	assert.throws(() => new Document({ openapi: '2.0', paths: {} }), /Expected/);
});
test('3.0 YAML and local refs', async (t) => {
	const cwd = fs.mkdtempSync(join(tmpdir(), 'oa-'));
	t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
	const source = join(cwd, 'example.yaml');
	fs.writeFileSync(source, 'openapi: 3.0.3\npaths:\n  /items:\n    get:\n      responses:\n        200: {description: OK}\n');
	assert.equal((await readDocument({ source })).operations[0].id, 'GET /items');
	await assert.rejects(readDocument({ source: 'http://localhost:1', tokenEnv: 'TOKEN' }), /HTTPS/);
});
test('CLI: config, dry run, complete feature, sync, user edits, conflicts and CI', (t) => {
	const cwd = fs.mkdtempSync(join(tmpdir(), 'oa-integration-'));
	t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
	const write = (file, value) => {
		fs.mkdirSync(join(cwd, file, '..'), { recursive: true });
		fs.writeFileSync(join(cwd, file), value);
	};
	const read = (file) => fs.readFileSync(join(cwd, file), 'utf8');
	const run = (expected, ...args) => {
		const r = spawnSync(process.execPath, [resolve('dist/index.js'), 'openapi', ...args, '--json'], {
			cwd,
			encoding: 'utf8',
			timeout: 30000
		});
		assert.equal(r.status, expected, r.stdout + r.stderr);
		return JSON.parse(r.stdout);
	};
	const api = spec();
	const save = () => write('openapi.json', JSON.stringify(api));
	save();
	run(0, 'init');
	run(1, 'init');
	write(
		'azure-net.openapi.ts',
		read('azure-net.openapi.ts').replace("datasource: 'ApiDatasource'", "datasource: 'ApiDatasource', response: { data: 'data' }")
	);
	assert.deepEqual(run(0, 'inspect', '--sources').sources, ['api']);
	assert.equal(run(0, 'inspect', '--schema', 'Status').schema.enum.length, 2);
	write('src/app/ApplicationCore/Http/ApiDatasource/Datasource.ts', 'export interface IApiDatasource {} export class ApiDatasource {}');
	write(
		'src/app/ApplicationCore/Http/ApiDatasource/HttpProvider.ts',
		'export const HttpProvider = new CompositionRoot({ register: () => ({ApiDatasource: () => new ApiDatasource()}) });'
	);
	write('src/app/ApplicationCore/Validation/BaseValidator.ts', 'export abstract class BaseValidator<T> {}');
	const args = [
		'generate',
		'--context',
		'Shop',
		'--aggregate',
		'Item',
		'--tag',
		'Items',
		'--boundary',
		'Public',
		'--scope',
		'Items',
		'--validators'
	];
	assert.ok(run(0, ...args, '--dry-run').files.length > 10);
	assert.ok(!fs.existsSync(join(cwd, 'src/app/Contexts')));
	assert.ok(!fs.existsSync(join(cwd, '.azure-net')));
	assert.match(run(1, ...args, '--operation', 'GET /items', '--yes').error, /either/);
	const collision = 'src/app/Contexts/Shop/Item/Domain/Resources/ItemResource.ts';
	write(collision, 'export interface IItemResource { other: boolean }');
	assert.match(run(1, ...args, '--yes').error, /Conflicting existing OpenAPI type/);
	assert.equal(read(collision), 'export interface IItemResource { other: boolean }');
	fs.unlinkSync(join(cwd, collision));
	run(0, ...args, '--yes');
	assert.match(run(1, ...args, '--yes').error, /Already generated/);
	const file = 'src/app/Contexts/Shop/Item/Domain/Resources/ItemResource.ts';
	const validator = 'src/app/Presentation/Public/Scopes/Items/Validators/CreateItemCommandValidator.ts';
	assert.match(read(validator), /r.email\(\), r.maxLength\(100\)/);
	assert.match(read(validator), /r.integer\(\), r.min\(0\)/);
	const original = read(file);
	assert.deepEqual(run(0, 'check').changes, []);
	write(file, original.replace('id: string;', 'id: string;\n localLabel?: string;'));
	const properties = api.components.schemas.Item.allOf[1].properties;
	properties.price = { type: 'number' };
	save();
	assert.equal(run(1, 'check').changes.length, 1);
	run(0, 'check', '--breaking-only');
	run(0, 'sync', '--dry-run');
	assert.doesNotMatch(read(file), /price/);
	run(0, 'sync', '--yes');
	assert.match(read(file), /price\?: number/);
	assert.match(read(file), /localLabel/);
	write(file, read(file).replace('price?: number', 'price?: boolean'));
	const manual = read(file);
	properties.price = { type: 'string' };
	save();
	run(1, 'check', '--breaking-only');
	assert.match(run(1, 'sync', '--yes').error, /conflict/i);
	assert.equal(read(file), manual);
	assert.equal(run(0, 'diff').changes.length, 1);
	delete api.paths['/items'].get;
	save();
	assert.match(run(1, 'sync', '--yes').error, /removed/);
});
