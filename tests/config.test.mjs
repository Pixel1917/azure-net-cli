import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@azure-net/cli';
import { resolveConfig } from '../dist/config/resolveConfig.js';
import { initializeConfig, updateConfig, prepareConfigUpdate } from '../dist/config/updateConfig.js';

const project = async (t) => {
	const root = await mkdtemp(join(tmpdir(), 'azure net #config-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const put = (file, value = '') => writeFile(join(root, file), value);
	return { root, put, config: (source) => put('azure-net.config.ts', source), read: () => resolveConfig(root) };
};

test('public entry is a pure config helper', async () => {
	assert.deepEqual(Object.keys(await import('@azure-net/cli')), ['defineConfig']);
	const value = { runChecksBeforePush: false };
	assert.equal(defineConfig(value), value);
});

test('missing config is read-only and fresh install only creates minimal settings', async (t) => {
	const { root, read } = await project(t);
	const defaults = {
		appBoundaries: ['Shared', 'Public'],
		defaultValidator: 'BaseValidator',
		packageManager: 'npm',
		runChecksBeforePush: true
	};
	assert.deepEqual(await read(), defaults);
	assert.deepEqual(await readdir(root), []);
	await initializeConfig(root);
	const source = await readFile(join(root, 'azure-net.config.ts'), 'utf8');
	assert.match(source, /defineConfig\(/);
	assert.doesNotMatch(source, /packageManager|runChecksBeforePush|defaultValidator/);
	assert.deepEqual(await read(), defaults);
});

for (const [file, manager] of [
	['bun.lockb', 'bun'],
	['bun.lock', 'bun'],
	['pnpm-lock.yaml', 'pnpm'],
	['yarn.lock', 'yarn'],
	['package-lock.json', 'npm']
]) {
	test('package manager priority for ' + file, async (t) => {
		const { put, read, config } = await project(t);
		await put(file);
		assert.equal((await read()).packageManager, manager);
		await put('package.json', '{"packageManager":"pnpm@9.0.0"}');
		assert.equal((await read()).packageManager, 'pnpm');
		await config("export default {packageManager:'bun'}");
		assert.equal((await read()).packageManager, 'bun');
	});
}

test('reads JS and TS modules, relative imports, typed helpers and TS override', async (t) => {
	const { put, config, read } = await project(t);
	await put('names.mjs', "export default ['Admin']");
	await put('azure-net.config.js', "import names from './names.mjs'; export default { appBoundaries:names };");
	assert.deepEqual((await read()).appBoundaries, ['Shared', 'Admin']);
	await config(
		"import {defineConfig, type AzureNetConfig} from '@azure-net/cli'; import names from './names.mjs'; const settings: AzureNetConfig = {appBoundaries: [...names, 'Account'], runChecksBeforePush:false}; export default defineConfig(settings);"
	);
	assert.deepEqual((await read()).appBoundaries, ['Shared', 'Admin', 'Account']);
	assert.equal((await read()).runChecksBeforePush, false);
});

test('configuration runs once, reloads when edited and picks up new folders', async (t) => {
	const { root, config, read } = await project(t);
	await config(
		"import {appendFileSync} from 'node:fs'; appendFileSync(new URL('./calls',import.meta.url),'x'); export default {appBoundaries:['Admin','Shared']}"
	);
	await Promise.all(Array.from({ length: 10 }, read));
	await mkdir(join(root, 'src/app/Presentation/Account'), { recursive: true });
	assert.deepEqual((await read()).appBoundaries, ['Shared', 'Admin', 'Account']);
	assert.equal(await readFile(join(root, 'calls'), 'utf8'), 'x');
	await config("export default { defaultValidator:'CustomValidator' }");
	assert.equal((await read()).defaultValidator, 'CustomValidator');
	assert.deepEqual((await read()).appBoundaries, ['Shared', 'Account']);
});

for (const value of [
	"appBoundaries: ['Admin','Admin']",
	"appBoundaries: ['API','Api']",
	"appBoundaries:['Ui']",
	"appBoundaries:['../Admin']",
	"appBoundaries:['lowercase']",
	'appBoundaries:[false]',
	"appBoundaries:'Admin'",
	"packageManager:'npm; exit 0'",
	'packageManager: null',
	"defaultValidator:'bad-name'",
	'defaultValidator:5',
	"runChecksBeforePush:'false'"
])
	test('rejects ' + value, async (t) => {
		const { config, read } = await project(t);
		await config('export default {' + value + '}');
		await assert.rejects(
			read(),
			new RegExp('azure-net.config.ts.*' + (value.startsWith('appBoundaries') ? '[Bb]oundar' : value.split(':')[0]))
		);
	});

test('settings preserve comments, CRLF, wrapper, trailing expressions and repeated updates', async (t) => {
	const { config, read } = await project(t);
	const original =
		"import {defineConfig} from '@azure-net/cli';\r\nexport default defineConfig({\r\n  appBoundaries: ['Admin'] // keep\r\n});\r\nexport const extra = 1;";
	const next = updateConfig(original, 'runChecksBeforePush', false);
	assert.ok(next.includes("['Admin'], // keep\r\n  runChecksBeforePush: false\r\n});"));
	assert.ok(next.endsWith('export const extra = 1;'));
	assert.equal(updateConfig(next, 'runChecksBeforePush', false), next);
	await config(next);
	assert.equal((await read()).runChecksBeforePush, false);
});

test('prepared writes do not replace edits made between read and commit', async (t) => {
	const { root, config } = await project(t);
	const cwd = process.cwd();
	process.chdir(root);
	try {
		await config('export default {};');
		const save = await prepareConfigUpdate('defaultValidator', 'UserValidator');
		await config('export default { /* manual edit */ };');
		await assert.rejects(save(), /changed during update/);
		assert.match(await readFile('azure-net.config.ts', 'utf8'), /manual edit/);
	} finally {
		process.chdir(cwd);
	}
});

for (const fields of [
	'runChecksBeforePush',
	'runChecksBeforePush: true, ...defaults',
	'...defaults',
	'get runChecksBeforePush() { return true; }'
]) {
	test('no duplicate keys after update: ' + fields, async (t) => {
		const { config, read } = await project(t);
		const input =
			"import {defineConfig} from '@azure-net/cli'; const runChecksBeforePush = true; const defaults = {runChecksBeforePush}; export default defineConfig({" +
			fields +
			'});';
		const output = updateConfig(input, 'runChecksBeforePush', false);
		await config(output);
		assert.equal((await read()).runChecksBeforePush, false);
		assert.equal(updateConfig(output, 'runChecksBeforePush', false), output);
		const ts = (await import('typescript')).default;
		const file = ts.createSourceFile('config.ts', output, ts.ScriptTarget.Latest, true);
		const visit = (node) => {
			if (ts.isObjectLiteralExpression(node)) assert.ok(node.properties.filter((p) => p.name?.text === 'runChecksBeforePush').length <= 1);
			ts.forEachChild(node, visit);
		};
		visit(file);
	});
}
