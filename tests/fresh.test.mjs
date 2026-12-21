import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import prompts from 'prompts';
import install from '../dist/install/installFresh.js';
import { bundleKitForSsr, enableHydratable } from '../dist/utils/viteConfig.js';

const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const dependencies = fileURLToPath(new URL('../node_modules/', import.meta.url));
const vite =
	"import { sveltekit } from '@sveltejs/kit/vite';\nimport {defineConfig} from 'vite';\nexport default defineConfig({ plugins:[sveltekit()], ssr:{noExternal:['other']} });\n";
const setup = async (t) => {
	const root = await fs.mkdtemp(join(tmpdir(), 'fresh-kit-'));
	t.after(() => fs.rm(root, { recursive: true, force: true }));
	const put = async (file, source) => {
		const path = join(root, file);
		await fs.mkdir(join(path, '..'), { recursive: true });
		await fs.writeFile(path, source);
	};
	const read = (file) => fs.readFile(join(root, file), 'utf8');
	const run = (...args) =>
		execFileSync(process.execPath, [cli, 'install', 'fresh', ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
	await put('package.json', '{"type":"module","private":true}');
	await put('vite.config.ts', vite);
	return { root, put, read, run };
};

test('fresh --dry-run is non-interactive and read only', async (t) => {
	const { root, run, read } = await setup(t);
	assert.match(run('--dry-run'), /hooks.server.ts/);
	assert.deepEqual((await fs.readdir(root)).sort(), ['package.json', 'vite.config.ts']);
	assert.equal(await read('vite.config.ts'), vite);
	assert.equal(await read('package.json'), '{"type":"module","private":true}');
});

test('fresh --yes is repeatable and has no legacy entrypoints', async (t) => {
	const { root, run, read } = await setup(t);
	run('--yes');
	const snapshot = async () =>
		Promise.all(
			(await fs.readdir(root, { recursive: true, withFileTypes: true }))
				.filter((f) => f.isFile())
				.map(async (f) => {
					const file = join(f.parentPath, f.name);
					return file + (await fs.readFile(file, 'utf8'));
				})
		);
	const first = await snapshot();
	run('-y');
	assert.deepEqual(await snapshot(), first);
	assert.match(await read('src/hooks.server.ts'), /createServerHooks\(app\)/);
	assert.match(await read('src/hooks.client.ts'), /createClientHooks\(app\)/);
	assert.match(await read('src/hooks.ts'), /reroute, transport/);
	assert.match(await read('src/routes/+layout.svelte'), /app.register\(\)/);
	assert.equal(JSON.parse(await read('package.json')).imports['#program'], undefined);
	assert.doesNotMatch(first.join('\n'), /AzureNetPlugin|program\.ts|@azure-net\/kit\/plugin/);
	assert.match(await read('vite.config.ts'), /noExternal:\['@azure-net\/kit', 'other'\]/);
});

test('existing JS hooks, TS hooks, layout and bootstrap remain user-owned', async (t) => {
	const { put, read, run } = await setup(t);
	const files = ['src/hooks.js', 'src/hooks.client.js', 'src/hooks.server.ts', 'src/bootstrap/index.ts', 'src/routes/+layout.svelte'];
	const source = (file) => (file.includes('bootstrap') ? 'export { custom as app };' : '// custom ' + file);
	for (const file of files) await put(file, source(file));
	const output = run('-y');
	for (const file of files) assert.equal(await read(file), source(file));
	for (const file of ['src/hooks.ts', 'src/hooks.client.ts']) await assert.rejects(read(file), { code: 'ENOENT' });
	assert.match(output, /sequence/);
	assert.match(output, /app.register/);
});

for (const [file, source] of [
	['vite.config.ts', vite.replace('sveltekit()', 'sveltekit(dynamic())')],
	['vite.config.ts', vite.replace('sveltekit()', 'sveltekit({compilerOptions:{experimental:{async:false}}})')],
	['vite.config.ts', vite.replace("['other']", 'getPackages()')],
	['vite.config.ts', "import { AzureNetPlugin } from '@azure-net/kit/plugin';\n" + vite],
	['svelte.config.js', 'export default {};'],
	['src/bootstrap/index.ts', 'export const AppBootstrap = () => {};'],
	['package.json', '{"imports":{"#bootstrap":"./custom.ts"}}']
])
	test('preflight leaves files intact: ' + source.slice(-80), async (t) => {
		const { root, put, read, run } = await setup(t);
		await put(file, source);
		const before = await fs.readdir(root);
		assert.throws(() => run('--yes'));
		assert.deepEqual(await fs.readdir(root), before);
		assert.equal(await read(file), source);
		assert.equal(await read('vite.config.ts'), file === 'vite.config.ts' ? source : vite);
	});

for (const entry of ["'other'", 'true', '/custom/', "['other', /regex/]", "['@azure-net/kit']"])
	test('merge SSR once: ' + entry, () => {
		const source = vite
			.replace("['other']", entry)
			.replace('sveltekit()', 'sveltekit({compilerOptions:{experimental:{ /* keep */ async: true }}})');
		const output = bundleKitForSsr(enableHydratable(source));
		assert.ok(output.includes('/* keep */'));
		assert.equal(bundleKitForSsr(enableHydratable(output)), output);
		assert.equal(output.split('@azure-net/kit').length, entry === 'true' ? 1 : 2);
	});

test('real Kit 7: typecheck, build and concurrent SSR in both locales', async (t) => {
	const { root, put } = await setup(t);
	const modules = join(root, 'node_modules');
	await fs.mkdir(join(modules, '@azure-net/kit'), { recursive: true });
	for (const dep of ['@sveltejs', 'svelte', 'vite', 'typescript', '@types'])
		await fs.symlink(join(dependencies, dep), join(modules, dep), 'dir');
	const kit = join(dependencies, '@azure-net/kit');
	const installed = JSON.parse(await fs.readFile(join(kit, 'package.json'), 'utf8'));
	const requireKit = createRequire(join(await fs.realpath(kit), 'package.json'));
	for (const dep of Object.keys(installed.dependencies ?? {}))
		await fs.symlink(dirname(requireKit.resolve(dep + '/package.json')), join(modules, dep), 'dir');
	await fs.symlink(fileURLToPath(new URL('../', import.meta.url)), join(modules, '@azure-net/cli'), 'dir');
	for (const file of ['dist', 'package.json', ...(installed.files?.includes('environment') ? ['environment'] : [])])
		await fs.cp(join(dependencies, '@azure-net/kit', file), join(modules, '@azure-net/kit', file), { recursive: true });
	await put(
		'tsconfig.json',
		JSON.stringify({
			extends: '$app/tsconfig',
			compilerOptions: { strict: true, skipLibCheck: true, moduleResolution: 'bundler', module: 'ESNext' },
			include: ['src', 'vite.config.ts']
		})
	);
	await put('src/app.html', '<!doctype html><html lang="en"><head>%sveltekit.head%</head><body><div>%sveltekit.body%</div></body></html>');
	await put(
		'src/routes/+page.svelte',
		`<script lang="ts">import { TranslationManager } from '#bootstrap/Localization';</script><h1>Locale {TranslationManager.locale}</h1>`
	);
	const previous = process.cwd();
	try {
		process.chdir(root);
		prompts.inject([
			true,
			true,
			'Api',
			true,
			'Api',
			true,
			true,
			true,
			'BaseValidator',
			'i18n',
			true,
			true,
			true,
			'en, ru',
			'en',
			false,
			false
		]);
		await install();
		assert.deepEqual(prompts._injected, []);
	} finally {
		prompts._injected = [];
		process.chdir(previous);
	}
	const exec = (name, ...args) => execFileSync(join(dependencies, '.bin', name), args, { cwd: root, stdio: 'pipe', encoding: 'utf8' });
	exec('svelte-kit', 'sync');
	exec('tsc', '--noEmit');
	exec('svelte-check', '--tsconfig', './tsconfig.json');
	exec('vite', 'build');
	const load = (file) => import(pathToFileURL(join(root, '.svelte-kit/output/server', file)).href);
	const { Server } = await load('index.js');
	const { manifest } = await load('manifest.js');
	const server = new Server(manifest);
	await server.init({ env: {} });
	await Promise.all(
		Array.from({ length: 32 }, async (_, i) => {
			const locale = i % 2 ? 'ru' : 'en';
			const response = await server.respond(new Request('http://localhost/', { headers: { 'accept-language': locale } }), {
				getClientAddress: () => '127.0.0.1'
			});
			assert.equal(response.status, 200);
			assert.ok((await response.text()).includes('Locale ' + locale));
		})
	);
});

test('fresh preserves a user Prettier configuration instead of replacing it', async (t) => {
	const { root, put, read } = await setup(t);
	await put('.prettierrc', '{"tabWidth": 8}');
	const previous = process.cwd();
	try {
		process.chdir(root);
		prompts.inject([false, false, false, false, false, false]);
		await install();
		assert.deepEqual(prompts._injected, []);
		assert.equal(await read('.prettierrc'), '{"tabWidth": 8}');
	} finally {
		process.chdir(previous);
	}
});

test('fresh refuses duplicate hook extensions before changing Vite', async (t) => {
	const { put, read, run } = await setup(t);
	await put('src/hooks.server.ts', 'export {};');
	await put('src/hooks.server.js', 'export {};');
	assert.throws(() => run('--yes'), /Conflicting/);
	assert.equal(await read('vite.config.ts'), vite);
});
