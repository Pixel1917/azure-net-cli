import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import prompts from 'prompts';
import createDatasource from '../dist/scaffolds/createDatasource.js';
import createResponse from '../dist/scaffolds/createResponse.js';

import validator from '../dist/scaffolds/createValidator.js';
import rule from '../dist/scaffolds/createValidatorRule.js';
import { discoverHttpSources } from '../dist/utils/httpSources.js';
import { generateFeature } from '../dist/generate/feature/generateFeature.js';

async function fixture(run) {
	const previous = process.cwd();
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-core-cancel-'));
	process.chdir(dir);
	try {
		await run(dir);
	} finally {
		prompts._injected = [];
		process.chdir(previous);
		await fs.rm(dir, { recursive: true, force: true });
	}
}

test('cancelling response creation never silently generates a raw datasource', () =>
	fixture(async () => {
		prompts.inject(['Api', true, new Error('cancel')]);
		await createDatasource();
		await assert.rejects(fs.access('src/app/ApplicationCore/Http/ApiDatasource/Datasource.ts'), { code: 'ENOENT' });
	}));

test('cancelling response wrapper prompt leaves the source untouched', () =>
	fixture(async () => {
		prompts.inject(['Api', new Error('cancel')]);
		await createResponse('ApiDatasource');
		await assert.rejects(fs.access('src/app/ApplicationCore/Http/ApiDatasource/ApiResponse.ts'), { code: 'ENOENT' });
	}));

const root = 'src/app/ApplicationCore/Http/ApiDatasource';
const run = async (fn, ...answers) => {
	prompts.inject(answers);
	await fn();
	assert.deepEqual(prompts._injected, []);
};

for (const [label, fn, answers] of [
	['validator name', validator, []],
	['language preset', validator, ['BaseValidator']],
	['default validator', validator, ['BaseValidator', 'en']],
	['rule name', rule, []],
	['response selection', createDatasource, ['Api']],
	['provider', createDatasource, ['Api', true, 'Api', true]]
])
	test('cancel before writing: ' + label, () =>
		fixture(async () => {
			await run(fn, ...answers, new Error('cancel'));
			assert.deepEqual(await fs.readdir('.'), []);
		})
	);

for (const [fn, name] of [
	[validator, 'Validator'],
	[validator, 'Index'],
	[rule, 'Default'],
	[rule, 'await'],
	[createDatasource, 'Http'],
	[createResponse, 'Base'],
	[createResponse, 'Http']
]) {
	test('reject conflicting name: ' + fn.name + ' ' + name, () =>
		fixture(async () => {
			await assert.rejects(run(fn, ...(fn === createResponse ? ['Api'] : []), name), /reserved artifact name/);
			assert.deepEqual(await fs.readdir('.'), []);
		})
	);
}

test('re-run adds a missing provider and preserves manual files and exports', () =>
	fixture(async () => {
		await run(createDatasource, 'Api', false, false);
		const file = root + '/Datasource.ts';
		const custom = (await fs.readFile(file, 'utf8')) + '// custom';
		await fs.writeFile(file, custom);
		await fs.writeFile(root + '/Private.ts', 'export const internal = 42;');
		const header = "import { ApiDatasource } from './Datasource';\nexport const manual = ApiDatasource;\n";
		await fs.writeFile(root + '/index.ts', header);
		await run(createDatasource, 'ApiDatasource', true);
		const index = await fs.readFile(root + '/index.ts', 'utf8');
		assert.ok(index.startsWith(header));
		assert.match(index, /export \* from ".\/Datasource"/);
		assert.doesNotMatch(index, /Private/);
		await fs.writeFile(root + '/HttpProvider.ts', '// manual');
		await run(createDatasource, 'ApiDatasource');
		assert.equal(await fs.readFile(root + '/index.ts', 'utf8'), index);
		assert.equal(await fs.readFile(root + '/HttpProvider.ts', 'utf8'), '// manual');
		assert.equal(await fs.readFile(file, 'utf8'), custom);
	}));

test('only ready sources are offered to repositories, provider checked before feature writes', () =>
	fixture(async () => {
		await run(createResponse, 'Api', 'Api', true);
		assert.deepEqual(await discoverHttpSources(true), []);
		await run(createDatasource, 'ApiDatasource', true, 'Other', false, false);
		assert.deepEqual(await discoverHttpSources(true), ['ApiDatasource']);
		const content = await fs.readFile(root + '/Datasource.ts', 'utf8');
		assert.match(content, /Promise<OtherResponse<TData>>/);
		assert.doesNotMatch(content, /TMeta|Pick<|Result</);
		await assert.rejects(
			generateFeature({ context: 'Orders', aggregate: 'Order', datasource: 'ApiDatasource', composition: true, presenter: false }),
			/HttpProvider/
		);
		await assert.rejects(fs.access('src/app/Contexts/Orders/Order'), { code: 'ENOENT' });
	}));

test('response AST ignores comments and rejects unsupported generic constraints', () =>
	fixture(async () => {
		await fs.mkdir(root, { recursive: true });
		const file = root + '/ApiResponse.ts';
		await fs.writeFile(file, 'export interface IApiResponse<T extends Record<string, unknown>> {}\nexport class ApiResponse<T> {}');
		await assert.rejects(run(createDatasource, 'ApiDatasource', 'ApiResponse'), /unconstrained/);
		await assert.rejects(fs.access(root + '/Datasource.ts'), { code: 'ENOENT' });
		await fs.writeFile(file, '// export interface IApiResponse<A,B> {}\nexport class ApiResponse<T> {}');
		await run(createDatasource, 'ApiDatasource', 'ApiResponse', false);
		assert.doesNotMatch(await fs.readFile(root + '/Datasource.ts', 'utf8'), /IApiResponse|TMeta/);
	}));

test('invalid existing validator cannot become the default', () =>
	fixture(async () => {
		const dir = 'src/app/ApplicationCore/Validation';
		await fs.mkdir(dir, { recursive: true });
		await fs.writeFile(dir + '/Custom.ts', 'export const Custom = 1;');
		await assert.rejects(run(validator, 'Custom'), /abstract class/);
		assert.deepEqual(await fs.readdir('.'), ['src']);
		assert.deepEqual(await fs.readdir(dir), ['Custom.ts']);
	}));
