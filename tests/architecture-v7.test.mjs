import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyze } from '../dist/checks/index.js';
import generateRoutes from '../dist/generate/routes/generateRoutes.js';
import fresh from '../dist/install/installFresh.js';

const bin = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const write = async (file, content = '') => {
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, content);
};
const cli = (...args) => {
	const result = spawnSync(process.execPath, [bin, 'check', ...args, '--json'], { encoding: 'utf8', timeout: 15000 });
	assert.ok(result.stdout, result.stderr);
	return { status: result.status, ...JSON.parse(result.stdout) };
};
const scenario = (name, fn) =>
	test(name, async () => {
		const cwd = process.cwd(),
			dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-v7-'));
		try {
			process.chdir(dir);
			await fs.mkdir('src');
			await fn();
		} finally {
			process.chdir(cwd);
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
const problems = async (name) => (await analyze(name)).issues.map((i) => i.message).join('\n');
const ok = async (name) => assert.deepEqual((await analyze(name)).issues, []);
const scope = 'src/app/Presentation/Admin/Scopes/Account/';
const provider = "import {createProvider as factory} from '@azure-net/kit/presentation';";
const router = "import {Router, page} from '@azure-net/kit/client';";

scenario('only routes and Presentation/Shared escape reserved folder checks', async () => {
	for (const part of ['UtIlS', 'CoMmOn', 'CONSTS', 'shared']) {
		await write('src/routes/a/' + part + '/+page.svelte');
		await write('src/app/Presentation/Shared/Scopes/A/index.ts', 'export {};');
		await ok('structure');
		for (const parent of ['bootstrap', 'lib', 'routes2', 'app/Presentation/Admin/Ui', 'app/ApplicationCore']) {
			const dir = 'src/' + parent + '/' + part;
			await write(dir + '/Item.ts');
			assert.match(await problems('structure'), /prohibited|Shared is allowed/);
			await fs.rm(dir, { recursive: true });
		}
	}
});
scenario('provider constants have no use prefix requirement; index still rejects business code', async () => {
	await write(scope + 'index.ts', provider + 'export const ACCOUNT = factory(()=>({})); export const AccountProvider=factory(()=>({}));');
	await ok('internal');
	await write(scope + 'index.ts', 'export const SOME=123;');
	assert.match(await problems('presentation'), /Scope index/);
});
scenario('diagnostics do not duplicate functions and ignore legacy comments, external extension imports', async () => {
	await write('src/lib/Text.ts', "import 'other-package/runtime.js'; // createPresenter('a') createPresenter('a')");
	await write(scope + 'index.ts', 'export const helper=()=>0;');
	const { issues } = await analyze();
	assert.equal(issues.length, 1);
	assert.equal(issues[0].rule, 'functions');
});
scenario('all static alias sources coexist, including inherited paths and transparent barrels', async () => {
	await write('vite.config.ts', "export default {resolve:{alias:{ v:'src/app/Contexts/Sales'}}}");
	await write('svelte.config.js', "export default {kit:{alias:{ s:'src/app/Contexts/Sales'}}}");
	await write('config/base.json', JSON.stringify({ compilerOptions: { paths: { '@sales/*': ['../src/app/Contexts/Sales/*'] } } }));
	await write('tsconfig.json', '{"extends":"./config/base.json"}');
	await write('src/lib/A.ts', "export * from './B';");
	await write('src/lib/B.ts', "export * from './A';export * from '#contexts/Sales/Book/Domain';");
	await write('src/app/ApplicationCore/Leak.ts', "import 'v/Foo';import 's/Foo';import '@sales/Foo';import '$lib/A';");
	assert.equal((await analyze('boundaries')).issues.length, 4);
});
scenario('named reexports do not taint other symbols in the same barrel', async () => {
	await write('src/lib/Bridge.ts', "export { X } from '#contexts/Shop/Book/Domain'; export { Y } from './Y';");
	await write('src/app/ApplicationCore/A.ts', "import { Y } from '$lib/Bridge';");
	await ok('boundaries');
	await write('src/app/ApplicationCore/A.ts', "import { X as A } from '$lib/Bridge';");
	assert.match(await problems('boundaries'), /ApplicationCore/);
});
scenario('presentation boundaries, wiring and layered dependency direction', async () => {
	const root = 'src/app/Contexts/Sales/Order/';
	await write(root + 'Domain/Leak.ts', "import '#contexts/Sales/Composition';");
	await write(root + 'Application/Leak.ts', "import '../Infrastructure/Repositories';");
	await write(scope + 'index.ts', "import '#contexts/Sales/Composition';");
	await write(scope + 'OrderPresenter.ts', "import '#contexts/Sales/Composition';");
	await write(
		'src/app/Presentation/Admin/Ui/Card.ts',
		"import '#contexts/Sales/Order/Application';import '#contexts/Sales/Order/Infrastructure';import '#presentation';"
	);
	assert.equal((await analyze('boundaries')).issues.length, 6);
});
scenario('DTO folders, export indexes and ClassMirror contract provenance', async () => {
	const root = 'src/app/Contexts/Sales/Order/';
	await write(root + 'Domain/DTO/Bad.ts', 'export interface IBad {}');
	await write(root + 'Domain/DTO/Queries/BadQuery.ts', 'export interface IBadCommand {}');
	await write(
		root + 'Application/UseCases/OrderUseCases.ts',
		"import {ClassMirror as Mirror} from '@azure-net/kit/tools';import {IConcrete} from './Concrete';export class OrderUseCases extends Mirror.of<IConcrete>() {}"
	);
	await write(root + 'Application/UseCases/Concrete.ts', 'export class IConcrete {}');
	const result = await problems('domain');
	for (const pattern of [/Commands or Queries/, /end with Query/, /Missing public Domain/, /ClassMirror/]) assert.match(result, pattern);
});
scenario('composition catches async register, resolve call, missing composition and cycles', async () => {
	await write(
		'src/app/ApplicationCore/A.ts',
		"import {CompositionRoot as R} from '@azure-net/kit';const A=new R({register:async()=>({}),dependsOn:{B:B.resolve()}});const B=new R({dependsOn:{A}});"
	);
	for (const file of ['Application/UseCases/AUseCases', 'Infrastructure/Repositories/ARepository'])
		await write('src/app/Contexts/A/A/' + file + '.ts');
	const result = await problems('composition');
	for (const p of [/synchronous/, /instead|not .resolve/, /Circular/, /Composition.ts/]) assert.match(result, p);
});
scenario('provider cycles follow aliases, not deferred method calls', async () => {
	await write(scope + 'index.ts', provider + 'export const A=factory(()=>({later:()=>B()}));export const B=factory(()=>new Store(A()));');
	await ok('presentation');
	await write(
		scope + 'index.ts',
		provider +
			'export const A=factory(()=>new Store(B()));export const B=factory(()=>new Store(A()));export const C=factory(async()=>({}));'
	);
	assert.match(await problems('presentation'), /Circular/);
	assert.match(await problems('presentation'), /synchronous/);
});
scenario('SSR distinguishes instance, module, method and factory lookups', async () => {
	await write(scope + 'index.ts', provider + 'export const Account=factory(()=>({}));');
	const code = "import {Account} from '#presentation/Admin/Scopes/Account'; Account();";
	await write('src/routes/+page.svelte', '<script>' + code + '</script>');
	await ok('runtime');
	await write('src/routes/+page.svelte', '<script module>' + code + '</script>');
	assert.match(await problems('runtime'), /module level/);
	await write('src/routes/+page.svelte', '');
	await write(
		'src/lib/Test.ts',
		"import { CompositionRoot } from '@azure-net/kit';const root=new CompositionRoot({});class User {get(){return root.resolve();}}"
	);
	await ok('runtime');
	await write('src/lib/Leak.ts', code);
	assert.match(await problems('runtime'), /module level/);
});
scenario('standard hook sequence, custom wiring, unavailable server and layout mistakes', async () => {
	await write('src/bootstrap/index.ts', "import {AzureNetKitApp} from '@azure-net/kit';export const app=new AzureNetKitApp();");
	const imports = "import {app} from '#bootstrap';";
	await write('src/routes/+layout.svelte', '<script>' + imports + 'app.register()</script>');
	assert.match(await problems('runtime'), /Missing server/);
	await write(
		'src/hooks.server.ts',
		imports +
			"import {createServerHooks} from '@azure-net/kit/server';const hooks=createServerHooks(app);export const handle=sequence(custom,hooks.handle);"
	);
	await ok('runtime');
	for (const script of [
		'<script module>' + imports + 'app.register()</script>',
		'<script>' + imports + 'onMount(()=>app.register())</script>',
		'<script>' + imports + '</script>'
	]) {
		await write('src/routes/+layout.svelte', script);
		assert.match(await problems('runtime'), /app.register/);
	}
	await write('src/routes/+layout.svelte', '<script>' + imports + 'app.register()</script>');
	await write('src/hooks.server.ts', "export {handle} from './Server';");
	assert.equal(cli('runtime').warnings, 1);
	assert.equal(cli('runtime', '--strict').status, 1);
});
scenario('kit-api migration diagnostics stay separate, old plugins are runtime errors', async () => {
	await write('src/lib/Legacy.ts', "import {RegisterProvider} from '@azure-net/kit/delivery';");
	await ok('internal');
	assert.match(await problems('kit-api'), /createProvider/);
	await write('vite.config.ts', "import plugin from '@azure-net/kit/plugin';");
	assert.match(await problems('runtime'), /AzureNetPlugin/);
});
scenario('generated routes: missing, moved, duplicate, stale and dynamic entries', async () => {
	await write('src/routes/(admin)/books/[id]/+page.svelte');
	await generateRoutes();
	await ok('routes');
	await write('src/routes/forgotten/+page.svelte');
	assert.match(await problems('routes'), /Unregistered/);
	await fs.rename('src/routes/(admin)', 'src/routes/(public)');
	assert.match(await problems('routes'), /routeId/);
	await write('src/bootstrap/Routes/Router.ts', router + "export const router=new Router([page('/old'),page('/old')]);");
	assert.match(await problems('routes'), /Duplicate/);
	assert.match(await problems('routes'), /No SvelteKit/);
	await write('src/bootstrap/Routes/Router.ts', router + 'export const router=new Router(dynamic());');
	const result = cli('routes');
	assert.equal(result.status, 0);
	assert.equal(result.warnings, 1);
});
scenario('Git checkout without empty directories preserves valid fresh installation', async () => {
	await write('package.json', '{"type":"module"}');
	await write('vite.config.ts', "import {sveltekit} from '@sveltejs/kit/vite';export default {plugins:[sveltekit()]};");
	await fresh({ yes: true });
	await ok('internal');
	await fs.rm('src/app', { recursive: true });
	await ok('internal');
});
scenario('check project script order, JSON, optional lint and mandatory check', async () => {
	const scripts = Object.fromEntries(['format:check', 'lint', 'check', 'test', 'build'].map((k) => [k, 'echo ' + k + ' >> stages']));
	const save = () => write('package.json', JSON.stringify({ scripts, packageManager: 'npm@10' }));
	await save();
	assert.equal(cli('project', '--test', '--build').status, 0);
	assert.equal((await fs.readFile('stages', 'utf8')).trim(), 'format:check\nlint\ncheck\ntest\nbuild');
	delete scripts.lint;
	await save();
	assert.equal(cli('project').warnings, 1);
	delete scripts.check;
	await save();
	assert.equal(cli('project').status, 1);
});
scenario('router checks isolate dynamic trees, ignore tests and respect explicit allow', async () => {
	await write('src/routes/a/+page.svelte');
	await write('src/Router.test.ts', router + 'new Router([]);export const sample=new Router(dynamic());');
	await write('src/Router.ts', router + "export const real=new Router([],{unknownRoutes:'allow'});");
	const { issues } = await analyze('routes');
	assert.equal(issues.length, 1);
	assert.match(issues[0].message, /Unregistered/);
	assert.equal(issues[0].severity, 'warning');
	await write('src/Router.ts', router + "export const first=new Router(dynamic());export const second=new Router([page('/a')]);");
	assert.equal((await analyze('routes')).issues.length, 1);
});
scenario('strict project check lists missing requested scripts even without lint', async () => {
	await write('package.json', '{}');
	const result = cli('project', '--strict', '--test', '--build');
	assert.equal(result.status, 1);
	assert.equal(result.errors, 3);
	assert.equal(result.warnings, 1);
});

scenario('router resolves imported constants, shorthand, option overrides and actual layout reset file names', async () => {
	await write('src/routes/(admin)/books/+page@.svelte');
	await write(
		'src/Options.ts',
		"export const url='/books' as const;export const defaults={unknownRoutes:'deny'} as const;export const routeId='/(admin)/books';"
	);
	await write(
		'src/Router.ts',
		router + "import {url,routeId} from './Options';const options={routeId};export const main=new Router([page(url, options)]);"
	);
	await ok('routes');
	await write(
		'src/Router.ts',
		router +
			"import {defaults} from './Options';const policy={...defaults,unknownRoutes:'allow'} as const;export const main=new Router([],policy);"
	);
	const { issues } = await analyze('routes');
	assert.equal(issues.length, 1);
	assert.equal(issues[0].severity, 'warning');
	assert.equal(issues[0].file, path.join('src', 'routes', '(admin)', 'books', '+page@.svelte'));
});
