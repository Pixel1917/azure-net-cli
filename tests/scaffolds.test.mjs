import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import ts from 'typescript';
import prompts from 'prompts';

const distRoot = new URL('../dist/', import.meta.url);
const run = async (file, answers = []) => {
	prompts._injected = [];
	prompts.inject(answers);
	const { default: action } = await import(new URL(file, distRoot));
	await action();
};
const exists = async (file) => fs.access(file);
const read = async (file) => fs.readFile(file, 'utf8');
const fixture = async (fn) => {
	const previous = process.cwd();
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-scaffolds-'));
	process.chdir(dir);
	try {
		await fn(dir);
	} finally {
		process.chdir(previous);
		await fs.rm(dir, { recursive: true, force: true });
	}
};

test('application core scaffolds work without config or context prompts', () =>
	fixture(async () => {
		const base = 'src/app/ApplicationCore';
		await run('scaffolds/createResponse.js', ['ApiDatasource', 'Api', true]);
		await run('scaffolds/createDatasource.js', ['__new__', 'MockApi', true, 'Api', true, true]);
		await run('scaffolds/createValidator.js', ['Schema', 'en', false]);
		await run('scaffolds/createValidatorRule.js', ['file-size']);
		await exists(`${base}/Validation/CustomRules/FileSize.ts`);
		assert.match(await read(`${base}/Http/MockApiDatasource/Datasource.ts`), /from '\.\/ApiResponse'/);
		await fs.writeFile(`${base}/Http/ApiDatasource/ApiResponse.ts`, '// preserved');
		await run('scaffolds/createResponse.js', ['ApiDatasource', 'Api', true]);
		assert.equal(await read(`${base}/Http/ApiDatasource/ApiResponse.ts`), '// preserved');
	}));

for (const response of [false, true]) {
	test(`fresh datasource creates its optional response inline (response=${response})`, () =>
		fixture(async () => {
			await fs.writeFile('package.json', JSON.stringify({ type: 'module' }));
			await fs.writeFile('vite.config.ts', "import { sveltekit } from '@sveltejs/kit/vite'; export default {plugins: [sveltekit()]};");
			await run('install/installFresh.js', [
				false,
				true,
				'Backend',
				response,
				...(response ? ['Envelope', true] : []),
				true,
				false,
				false,
				false,
				false,
				false
			]);
			assert.deepEqual(prompts._injected, []);
			const root = 'src/app/ApplicationCore/Http/BackendDatasource';
			const datasource = await read(`${root}/Datasource.ts`);
			if (response) {
				assert.match(await read(`${root}/EnvelopeResponse.ts`), /interface IEnvelopeResponse<TData, TMeta = unknown>/);
				assert.match(datasource, /from '\.\/EnvelopeResponse'/);
			} else {
				await assert.rejects(fs.access(`${root}/EnvelopeResponse.ts`), { code: 'ENOENT' });
				assert.match(datasource, /Promise<BaseResponse<TData>>/);
				assert.match(datasource, /new BaseResponse<TData>\(await callback\(this\)\)/);
			}
			assert.match(await read(`${root}/HttpProvider.ts`), /key: 'BackendDatasourceHttpProvider'/);
			await exists('src/bootstrap/index.ts');
			await exists('src/hooks.server.ts');
		}));
}

test('locales preserve IDs but normalize directories', () =>
	fixture(async () => {
		await run('scaffolds/createTranslationManager.js', ['en, pt-BR', 'pt-BR']);
		const root = 'src/bootstrap/Localization';
		await exists(`${root}/Locales/PtBR/index.ts`);
		assert.match(await read(`${root}/Locales/index.ts`), /'pt-BR':.*\.\/PtBR'/);
		assert.match(await read(`${root}/TranslationManager.ts`), /defaultLocale: 'pt-BR'/);
		assert.match(await read(`${root}/TranslationManager.ts`), /TranslationManager as KitTranslationManager/);
		assert.match(await read(`${root}/TranslationManager.ts`), /new KitTranslationManager\(/);
		assert.match(await read(`${root}/index.ts`), /export \* from ["']\.\/TranslationManager["']/);
		assert.equal(await read(`${root}/Locales/PtBR/index.ts`), 'export default {};\n');
		assert.match(await read(`${root}/TranslationManager.ts`), /useTranslations\(TranslationManager\)/);
		await assert.rejects(fs.access('src/program.ts'), { code: 'ENOENT' });
		assert.doesNotMatch(await read(`${root}/TranslationManager.ts`), /createTranslations|edges-translations|createStore|writable/);
	}));

test('routes use Bootstrap and resolve cwd per invocation', () =>
	fixture(async () => {
		await fs.mkdir('src/routes/(account)/users/[[id]]', { recursive: true });
		await fs.writeFile('src/routes/(account)/users/[[id]]/+page.svelte', '');
		await run('generate/routes/generateRoutes.js', []);
		assert.match(await read('src/bootstrap/Routes/Routes.ts'), /AccountRoutes/);
		const output = await read('src/bootstrap/Routes/Account/Routes.ts');
		assert.match(output, /\/users\/\[\[id\]\]/);
		assert.match(output, /routeId: '\/\(account\)\/users\/\[\[id\]\]'/);
	}));

test('UI artifacts preserve Svelte props and style API in Public and Admin workspaces', () =>
	fixture(async () => {
		await fs.mkdir('src/app/Presentation/Public/Ui', { recursive: true });
		await run('generate/ui/generateComponent.js', ['Public', 'page', 'account-home/user-card']);
		const flat = 'src/app/Presentation/Public/Ui/Components/Page/AccountHome/UserCard';
		assert.match(await read(`${flat}/Component.svelte`), /IUserCardProps.*\$props\(\)/s);
		assert.match(await read(`${flat}/Component.svelte`), /Style.module.scss/);
		await exists(`${flat}/Types.ts`);
		await exists(`${flat}/Style.module.scss`);
		await fs.rm('src/app/Presentation', { recursive: true });
		await fs.mkdir('src/app/Presentation/Admin/Ui', { recursive: true });
		await run('generate/ui/generateComponent.js', ['Admin', 'composition', 'order-list']);
		await exists('src/app/Presentation/Admin/Ui/Components/Composite/OrderList/index.ts');
		await run('generate/ui/generateComponent.js', ['Admin', 'core', 'button']);
		await exists('src/app/Presentation/Admin/Ui/Components/Core/Button/Types.ts');
	}));

test('prettier config writes only and preserve existing scripts', () =>
	fixture(async () => {
		await fs.writeFile('package.json', JSON.stringify({ scripts: { commit: 'custom' }, devDependencies: { keep: '1' } }));
		await run('plugins/prettierConfig.js');
		const pkg = JSON.parse(await read('package.json'));
		assert.equal(pkg.scripts.commit, 'custom');
		assert.deepEqual(pkg.devDependencies, { keep: '1' });
		await exists('.prettierrc');
		for (const absent of ['commitlint.config.js', 'release.config.js', '.husky', 'node_modules']) {
			await assert.rejects(fs.access(absent), { code: 'ENOENT' });
		}
		assert.deepEqual((await fs.readdir('.')).sort(), ['.prettierrc', 'package.json']);
	}));

for (const configSource of [
	`export default { groupRoutesFunc: (route) => { return route.rootGroup ?? 'app'; }, nested: { defaultSchemaFactory: 'untouched' } };\nexport const extra = () => ({ keep: true });`,
	`const config = { groupRoutesFunc(route) { return route.rootGroup ?? 'app'; }, defaultSchemaFactory: 'Old', defaultPresenterFactory: 'Old' };\nexport default config;`,
	`const defineConfig = (value) => value;\nexport default defineConfig({ groupRoutesFunc: (route) => route.rootGroup ?? 'app', defaultSchema: { name: 'Legacy' } });`
]) {
	test(`factory config updates preserve functions: ${configSource.slice(0, 35)}`, () =>
		fixture(async () => {
			await fs.writeFile('azure-net.config.ts', configSource);
			await run('scaffolds/createValidator.js', ['CustomSchema', 'en', true]);
			const { loadUserConfig } = await import(new URL('config/loadConfig.js', distRoot));
			const config = await loadUserConfig();
			assert.equal(config.defaultValidator, 'CustomSchema');
			assert.equal(config.groupRoutesFunc({ rootGroup: 'admin' }), 'admin');
			assert.equal(config.groupRoutesFunc({}), 'app');
			if (config.nested) assert.equal(config.nested.defaultSchemaFactory, 'untouched');
		}));
}

test('bootstrap and middleware managers are never overwritten', () =>
	fixture(async () => {
		await run('scaffolds/createBootstrap.js');
		for (const file of ['src/bootstrap/index.ts', 'src/bootstrap/Pipelines/Managers.ts']) await fs.writeFile(file, '// custom');
		await run('scaffolds/createBootstrap.js');
		for (const file of ['src/bootstrap/index.ts', 'src/bootstrap/Pipelines/Managers.ts']) assert.equal(await read(file), '// custom');
		await assert.rejects(fs.access('src/program.ts'), { code: 'ENOENT' });
	}));

const svelteCompiler = createRequire(import.meta.url)('svelte/compiler');
test('generated UI fixtures compile for Svelte client and server', () =>
	fixture(async () => {
		await fs.mkdir('src/app/Presentation/Public/Ui', { recursive: true });
		for (const [generator, answers, relative] of [
			['generateComponent', ['core', 'Card'], 'Components/Core/Card'],
			['generateComponent', ['composition', 'Feed'], 'Components/Composite/Feed'],
			['generateComponent', ['page', 'Button'], 'Components/Page/Button']
		]) {
			await run('generate/ui/' + generator + '.js', ['Public', ...answers]);
			const filename = path.resolve('src/app/Presentation/Public/Ui', relative, 'Component.svelte');
			for (const generate of ['client', 'server']) {
				const result = svelteCompiler.compile(await read(filename), { filename, generate });
				assert.equal(result.warnings.length, 0);
				assert.ok(result.js.code);
			}
		}
	}));

test('install fresh initializes without legacy config and creates hooks', () =>
	fixture(async () => {
		await fs.writeFile('package.json', JSON.stringify({ type: 'module' }));
		await fs.writeFile('vite.config.ts', "import { sveltekit } from '@sveltejs/kit/vite'; export default {plugins: [sveltekit()]};");
		await run('install/installFresh.js', Array(7).fill(false));
		await exists('src/hooks.server.ts');
		await exists('src/bootstrap/index.ts');
		await exists('src/app/Presentation/Public/Ui');
		const config = await read('azure-net.config.ts');
		assert.doesNotMatch(config, /contexts|sharedAlias/);
	}));

test('store generator creates a rune class and singleton accessor in a selected scope', () =>
	fixture(async () => {
		await fs.mkdir('src/app/Presentation/Public/Ui', { recursive: true });
		await fs.mkdir('src/app/Presentation/Public/Scopes/Identity', { recursive: true });
		await run('generate/module/generateStore.js', ['Public', 'Identity', 'CurrentUser']);
		const content = await read('src/app/Presentation/Public/Scopes/Identity/Stores/CurrentUser.svelte.ts');
		assert.match(content, /export class CurrentUser/);
		assert.match(content, /\$state<string \| null>/);
		assert.match(await read('src/app/Presentation/Public/Scopes/Identity/Stores/index.ts'), /lifecycle: 'singleton'/);
		assert.match(await read('src/app/Presentation/Public/Scopes/Identity/Stores/index.ts'), /CurrentUser\.svelte/);
	}));

test('translation scaffold preserves custom program pipelines', () =>
	fixture(async () => {
		await fs.mkdir('src', { recursive: true });
		const program =
			"import { createApp } from '@azure-net/kit';\nexport const { register } = createApp(app => app.useClient(() => console.log('keep')));\n";
		await fs.writeFile('src/program.ts', program);
		await run('scaffolds/createTranslationManager.js', ['en, ru', 'en']);
		assert.equal(await read('src/program.ts'), program);
	}));

test('translation scaffold preserves generated bootstrap', () =>
	fixture(async () => {
		await run('scaffolds/createBootstrap.js');
		const before = await read('src/bootstrap/index.ts');
		await run('scaffolds/createTranslationManager.js', ['en, ru', 'en']);
		assert.equal(await read('src/bootstrap/index.ts'), before);
	}));

test('application core datasource interfaces and optional provider match response metadata contracts', () =>
	fixture(async () => {
		await run('scaffolds/createResponse.js', ['ApiDatasource', 'Api', true]);
		await run('scaffolds/createDatasource.js', ['ApiDatasource', 'ApiResponse', true]);
		const base = 'src/app/ApplicationCore';
		assert.match(await read(`${base}/Http/ApiDatasource/ApiResponse.ts`), /interface IApiResponse<TData, TMeta = unknown>/);
		assert.match(await read(`${base}/Http/ApiDatasource/Datasource.ts`), /implements IApiDatasource/);
		assert.match(await read(`${base}/Http/ApiDatasource/Datasource.ts`), /HttpRequestCallback<IHttpResponse<IApiResponse<TData, TMeta>>>/);
		const provider = await read(`${base}/Http/ApiDatasource/HttpProvider.ts`);
		assert.match(provider, /new CompositionRoot/);
		assert.match(provider, /prefixUrl: ''/);
		await run('scaffolds/createDatasource.js', ['__new__', 'Other', true, 'Api', true, true]);
		assert.equal(await read(`${base}/Http/ApiDatasource/HttpProvider.ts`), provider);
		await run('scaffolds/createCookieInstance.js');
		assert.match(await read(`${base}/Cookies/Instance.ts`), /UniversalCookie.createInstance/);
	}));

test('middleware and error handler scaffolds use kit types and preserve Bootstrap', () =>
	fixture(async () => {
		await run('scaffolds/createBootstrap.js');
		const bootstrap = 'src/bootstrap/index.ts';
		await fs.writeFile(bootstrap, '// custom bootstrap');
		const logs = [];
		const originalLog = console.log;
		console.log = (...values) => logs.push(values.join(' '));
		try {
			await run('scaffolds/createMiddleware.js', ['Auth']);
			await run('scaffolds/createErrorHandler.js');
		} finally {
			console.log = originalLog;
		}
		const guidance = logs.join('\n');
		assert.match(guidance, /new ClientMiddlewareManager/);
		assert.match(guidance, /new ServerMiddlewareManager/);
		assert.match(guidance, /useServerError\(ErrorHandler\)/);
		assert.doesNotMatch(guidance, /useMiddlewares|useAzureNetKitError/);
		for (const side of ['Client', 'Server']) {
			const content = await read(`src/bootstrap/Pipelines/Middlewares/Auth/${side}.ts`);
			assert.match(content, new RegExp(`implements I${side}Middleware`));
			assert.match(content, /return next\(\)/);
		}
		assert.match(await read('src/bootstrap/Handlers/ErrorHandler.ts'), /AppServerErrorContext/);
		assert.match(await read('src/bootstrap/Handlers/ErrorHandler.ts'), /void error/);
		assert.equal(await read(bootstrap), '// custom bootstrap');
	}));

test('generated application core and bootstrap types compile against actual kit declarations', () =>
	fixture(async (dir) => {
		await run('scaffolds/createResponse.js', ['ApiDatasource', 'Api', true]);
		await run('scaffolds/createResponse.js', ['__new__', 'Plain', 'Plain', false]);
		await run('scaffolds/createDatasource.js', ['ApiDatasource', 'ApiResponse', true]);
		await run('scaffolds/createDatasource.js', ['PlainDatasource', 'PlainResponse', false]);
		await run('scaffolds/createDatasource.js', ['__new__', 'Raw', false, false]);
		await run('scaffolds/createCookieInstance.js');
		await run('scaffolds/createMiddleware.js', ['Auth']);
		await run('scaffolds/createErrorHandler.js');
		await run('scaffolds/createValidator.js', ['Schema', 'en', true]);
		await run('scaffolds/createValidatorRule.js', ['password']);
		const responsePath = 'src/app/ApplicationCore/Http/ApiDatasource/ApiResponse.ts';
		await fs.writeFile(
			responsePath,
			(await read(responsePath)).replace('protected unwrapData', 'getPaginated() { return this.get(); }\n protected unwrapData')
		);
		const { default: createBootstrap } = await import(new URL('scaffolds/createBootstrap.js', distRoot));
		await createBootstrap({ translations: true, errorHandler: true });
		const { installRuntime } = await import('../dist/install/runtime.js');
		await installRuntime();
		await run('scaffolds/createTranslationManager.js', ['en, ru', 'en']);
		await fs.writeFile(
			'src/bootstrap/TypecheckWiring.ts',
			`import { AzureNetKitApp } from '@azure-net/kit';
import type { IApiDatasource } from '../app/ApplicationCore/Http/ApiDatasource';
import { Schema, password } from '../app/ApplicationCore/Validation';
abstract class CheckContext extends Schema<{id: string}, { locale: string }> {}
password<string>();
const getPage = (api: IApiDatasource): Promise<{data: string[]; meta: number | undefined}> =>
 api.request<string[], number>(({http}) => http.get('/users')).then(res => res.getPaginated());
const download = (api: IApiDatasource): Promise<Blob> =>
 api.http.get('/file', {responseFormat: 'blob'}).then(res => res.data);
import {ClientMiddlewareManager} from '@azure-net/kit/client';
import {ServerMiddlewareManager} from '@azure-net/kit/server';
import { ErrorHandler } from './Handlers';
import { TranslationManager } from './Localization';
import { ClientAuthMiddleware, ServerAuthMiddleware } from './Pipelines/Middlewares';
const app = new AzureNetKitApp();
 app.useServerError(ErrorHandler);
 app.useTranslations(TranslationManager);
 app.useClient(() => { new ClientMiddlewareManager([ClientAuthMiddleware]).execute(); });
 app.useServer(async ({ event, resolve }) => { await new ServerMiddlewareManager([ServerAuthMiddleware]).execute(); return resolve(event); });
`
		);
		const kit = new URL('../node_modules/@azure-net/kit/dist/', import.meta.url).pathname;
		const roots = [
			'bootstrap/index.ts',
			'bootstrap/TypecheckWiring.ts',
			'hooks.server.ts',
			'hooks.client.ts',
			'hooks.ts',
			'app/ApplicationCore/Http/ApiDatasource/Datasource.ts',
			'app/ApplicationCore/Http/PlainDatasource/Datasource.ts',
			'app/ApplicationCore/Http/RawDatasource/Datasource.ts',
			'app/ApplicationCore/Http/ApiDatasource/HttpProvider.ts',
			'app/ApplicationCore/Cookies/Instance.ts',
			'app/ApplicationCore/Validation/Schema.ts',
			'bootstrap/Handlers/ErrorHandler.ts',
			'bootstrap/Pipelines/Middlewares/Auth/Client.ts',
			'bootstrap/Pipelines/Middlewares/Auth/Server.ts'
		].map((file) => path.join(dir, 'src', file));
		const program = ts.createProgram(roots, {
			strict: true,
			noEmit: true,
			skipLibCheck: true,
			target: ts.ScriptTarget.ES2022,
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			paths: {
				'#applicationCore/*': [path.join(dir, 'src/app/ApplicationCore/*')],
				'#bootstrap/*': [path.join(dir, 'src/bootstrap/*')],
				'#bootstrap': [path.join(dir, 'src/bootstrap/index.ts')],
				'@azure-net/kit': [path.join(kit, 'index.d.ts')],
				'@azure-net/kit/server': [path.join(kit, 'server-api/index.d.ts')],
				'$app/navigation': [path.join(kit, '../../../@sveltejs/kit/types/index.d.ts')],
				'@azure-net/kit/*': [path.join(kit, '*.d.ts'), path.join(kit, '*/index.d.ts')]
			}
		});
		const errors = ts.getPreEmitDiagnostics(program);
		assert.equal(
			errors.length,
			0,
			ts.formatDiagnosticsWithColorAndContext(errors, {
				getCurrentDirectory: () => dir,
				getCanonicalFileName: (f) => f,
				getNewLine: () => '\n'
			})
		);
	}));

for (const [packageManager, lockfile, expected] of [
	['pnpm@9.0.0', null, 'pnpm'],
	[null, 'yarn.lock', 'yarn'],
	[null, null, 'npm']
]) {
	test(`fresh package manager detects ${expected} without installing packages`, () =>
		fixture(async () => {
			await fs.writeFile('package.json', JSON.stringify({ packageManager }));
			if (lockfile) await fs.writeFile(lockfile, '');
			const { resolveConfig } = await import('../dist/config/resolveConfig.js');
			assert.equal((await resolveConfig()).packageManager, expected);
			await assert.rejects(fs.access('azure-net.config.ts'), { code: 'ENOENT' });
			await fs.writeFile('azure-net.config.ts', "export default { packageManager: 'bun', custom: true };");
			assert.equal((await resolveConfig()).packageManager, 'bun');
			assert.equal(await read('azure-net.config.ts'), "export default { packageManager: 'bun', custom: true };");
			await assert.rejects(fs.access('node_modules'), { code: 'ENOENT' });
		}));
}

for (const existing of [false, true]) {
	test(`fresh wires chosen bootstrap features only for a newly created Bootstrap (existing=${existing})`, () =>
		fixture(async () => {
			await fs.writeFile('package.json', JSON.stringify({ type: 'module' }));
			await fs.writeFile('vite.config.ts', "import { sveltekit } from '@sveltejs/kit/vite'; export default {plugins: [sveltekit()]};");
			const bootstrap = 'src/bootstrap/index.ts';
			if (existing) {
				await fs.mkdir(path.dirname(bootstrap), { recursive: true });
				await fs.writeFile(bootstrap, 'export const app = customApp; // preserve exactly\n');
			}
			await run('install/installFresh.js', [false, false, false, true, true, 'en, ru', 'en', false, false]);
			const source = await read(bootstrap);
			if (existing) assert.equal(source, 'export const app = customApp; // preserve exactly\n');
			else {
				assert.match(source, /useTranslations\(TranslationManager\)/);
				assert.match(source, /useServerError\(ErrorHandler\)/);
				assert.match(source, /import \{ TranslationManager \} from '#bootstrap\/Localization'/);
				assert.match(source, /import \{ ErrorHandler \} from '#bootstrap\/Handlers'/);
			}
			await exists('src/hooks.client.ts');
			const manager = await read('src/bootstrap/Localization/TranslationManager.ts');
			assert.match(manager, /new KitTranslationManager\(/);
			assert.doesNotMatch(manager, /createTranslations/);
			assert.equal(await read('src/bootstrap/Localization/Locales/En/index.ts'), 'export default {};\n');
		}));
}

test('fresh prints actionable follow-up instructions without modifying an existing layout', () =>
	fixture(async () => {
		await fs.writeFile('package.json', JSON.stringify({ type: 'module' }));
		await fs.writeFile('vite.config.ts', "import { sveltekit } from '@sveltejs/kit/vite'; export default {plugins: [sveltekit()]};");
		await fs.mkdir('src/routes', { recursive: true });
		const layout = '<!-- user-owned layout: preserve byte-for-byte -->\n';
		await fs.writeFile('src/routes/+layout.svelte', layout);
		const logs = [];
		const originalLog = console.log;
		console.log = (...values) => logs.push(values.join(' '));
		try {
			await run('install/installFresh.js', Array(8).fill(false));
		} finally {
			console.log = originalLog;
		}
		const output = logs.join('\n');
		assert.match(output, /src\/routes\/\+layout.svelte/);
		assert.match(output, /import \{ app \} from '#bootstrap';/);
		assert.match(output, /register\(\);/);
		assert.match(output, /synchronously during layout initialization/);
		assert.match(output, /Do not put it inside onMount, an effect, or a module script/);
		assert.match(output, /prefixUrl.*src\/app\/ApplicationCore\/Http\/<DatasourceName>\/HttpProvider.ts/);
		assert.match(output, /fill the empty dictionaries.*bootstrap\/Localization\/Locales/);
		assert.match(output, /azure-net check project/);
		assert.equal(await read('src/routes/+layout.svelte'), layout);
	}));

for (const errorHandler of [false, true]) {
	for (const translations of [false, true]) {
		test(`bootstrap uses void statements: errors=${errorHandler}, translations=${translations}`, () =>
			fixture(async () => {
				const { default: createBootstrap } = await import(new URL('scaffolds/createBootstrap.js', distRoot));
				await createBootstrap({ errorHandler, translations });
				const content = await read('src/bootstrap/index.ts');
				assert.match(content, /new AzureNetKitApp\(\)/);
				assert.equal(content.includes('app.useServerError(ErrorHandler);'), errorHandler);
				assert.equal(content.includes('app.useTranslations(TranslationManager);'), translations);
				assert.equal(content.includes("from '#bootstrap/Handlers'"), errorHandler);
				assert.equal(content.includes("from '#bootstrap/Localization'"), translations);
				assert.doesNotMatch(content, /return app|\)\.use/);
			}));
	}
}

for (const [preset, key, catalog] of [
	['ru', 'messages', 'validationMessagesRu'],
	['en', 'messages', 'validationMessagesEn'],
	['i18n', 'locales', 'validationMessagesI18n']
]) {
	test(`base validator scaffold uses ${preset} catalog and strict unknown keys`, () =>
		fixture(async () => {
			await run('scaffolds/createValidator.js', ['BaseValidator', preset, true]);
			const source = await read('src/app/ApplicationCore/Validation/BaseValidator.ts');
			assert.match(source, /export abstract class BaseValidator<T extends object, TContext = unknown> extends Validator<T, TContext>/);
			assert.match(source, /static override readonly configuration = validatorConfiguration/);
			assert.match(source, /unknownKeys: 'reject'/);
			assert.match(source, new RegExp(key + ': validationMessages'));
			assert.match(source, new RegExp(catalog + ' as validationMessages'));
			assert.doesNotMatch(source, /createSchemaFactory|createRules/);
			const { loadUserConfig } = await import(new URL('config/loadConfig.js', distRoot));
			assert.equal((await loadUserConfig()).defaultValidator, 'BaseValidator');
			await run('scaffolds/createValidatorRule.js', ['password']);
			assert.match(await read('src/app/ApplicationCore/Validation/CustomRules/Password.ts'), /ValidationRule<TValue, TData>/);
			assert.match(await read('src/app/ApplicationCore/Validation/CustomRules/Password.ts'), /return true/);
		}));
}

test('page and component commands work without prompts, compile on client and server and leave existing code alone', () =>
	fixture(async () => {
		const { execFileSync } = await import('node:child_process');
		const { fileURLToPath } = await import('node:url');
		const run = (...args) =>
			execFileSync(process.execPath, [fileURLToPath(new URL('index.js', distRoot)), 'generate', ...args], {
				stdio: 'pipe',
				timeout: 10000
			});
		const admin = ['--boundary', 'Admin'];
		const ui = 'src/app/Presentation/Admin/Ui/Components/';
		run('component', 'core', 'Buttons/Submit', ...admin);
		run('component', 'composite', 'Navigation', ...admin);
		run('component', 'scopes', 'Summary', ...admin, '--scope', 'Orders');
		run('component', 'page', 'Account', ...admin);
		for (const dir of ['Core/Buttons/Submit', 'Composite/Navigation', 'Scopes/Orders/Summary', 'Page/Account'])
			await exists(ui + dir + '/Component.svelte');
		await assert.rejects(exists('src/routes'), { code: 'ENOENT' });
		const route = '/(admin)/books/(details)/[id]';
		run('page', 'Books/BookPage', ...admin, '--route', route);
		const root = 'src/bootstrap/Routes/';
		const group = await read(root + 'Admin/Routes.ts');
		assert.match(group, /page\('\/books\/\[id\]'/);
		assert.ok(group.includes("routeId: '" + route + "'"));
		const target = 'src/routes' + route + '/+page.svelte';
		assert.match(await read(target), /import \{ BookPage \} from '#presentation\/Admin\/Ui\/Components\/Page\/Books\/BookPage'/);
		for (const file of [target, ui + 'Page/Books/BookPage/Component.svelte']) {
			for (const generate of ['server', 'client'])
				assert.deepEqual(svelteCompiler.compile(await read(file), { filename: file, generate }).warnings, []);
		}
		run('page', 'Home', ...admin, '--route', '/');
		assert.match(await read(root + 'Routes.ts'), /page\('\/'/);
		run('routes');
		assert.equal(await read(root + 'Admin/Routes.ts'), group);
		assert.throws(() => run('page', 'Duplicate', ...admin, '--route', '/books/[id]'), /Duplicate public/);
		await assert.rejects(exists(ui + 'Page/Duplicate'), { code: 'ENOENT' });
		await fs.writeFile(root + 'Admin/Routes.ts', 'export const routes = build();');
		assert.throws(() => run('page', 'Other', ...admin, '--route', '/(admin)/other'), /Cannot safely update/);
		await assert.rejects(exists(ui + 'Page/Other'), { code: 'ENOENT' });
		await assert.rejects(exists('src/routes/(admin)/other'), { code: 'ENOENT' });
	}));

test('page paths reject traversal, invalid separators, non-navigable paths and query strings', async () => {
	const { routeSegments } = await import('../dist/generate/ui/generatePage.js');
	for (const route of [
		'//host',
		'../up',
		'/x/../y',
		'/a//b',
		'/a?x=1',
		'/a#x',
		'/a\\b',
		'+page.svelte',
		'/.hidden',
		'/node_modules',
		'C:/root',
		'/books/[id',
		'/[]',
		'/[[...tail]]',
		'/[x][y]',
		'/[...rest]/[[lang]]',
		''
	])
		assert.throws(() => routeSegments(route));
	assert.deepEqual(routeSegments('/'), []);
	assert.deepEqual(routeSegments('/(public)/[[lang]]/[...path]'), ['(public)', '[[lang]]', '[...path]']);
});

test('cancelled UI prompts do not create an empty scope', () =>
	fixture(async () => {
		await fs.mkdir('src/app/Presentation/Public/Ui', { recursive: true });
		await run('generate/ui/generateComponent.js', ['Public', 'scopes', '__new__', 'Accounts', new Error('cancel')]);
		await assert.rejects(exists('src/app/Presentation/Public/Ui/Components'), { code: 'ENOENT' });
	}));
