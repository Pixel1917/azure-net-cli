import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import prompts from 'prompts';
import generateFeature from '../dist/generate/feature/generateFeature.js';
import generateRepositoryMethod from '../dist/generate/repository/generateRepositoryMethod.js';
import { mergeComposition, wireComposition } from '../dist/generate/composition/CompositionEditor.js';
import createDatasource from '../dist/scaffolds/createDatasource.js';
import createResponse from '../dist/scaffolds/createResponse.js';
import createSchema from '../dist/scaffolds/createValidator.js';
import generateDomain from '../dist/generate/domain/generateDomain.js';
import generateRoutes from '../dist/generate/routes/generateRoutes.js';
import generateIndexes from '../dist/generate/domain/generateDomainIndexes.js';
import { ensureDomainScaffold } from '../dist/generate/domain/DomainStructure.js';
import { buildRepositoryMethodCode } from '../dist/generate/repository/RepositoryMethods.js';

const kit = fileURLToPath(new URL('../node_modules/@azure-net/kit/', import.meta.url));

async function fixture(run) {
	const previous = process.cwd(),
		exit = process.exitCode;
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-aggregate-'));
	process.chdir(dir);
	const write = async (file, text) => {
		await fs.mkdir(path.dirname(file), { recursive: true });
		await fs.writeFile(file, text);
	};
	try {
		await run({ dir, write });
	} finally {
		prompts._injected = [];
		process.chdir(previous);
		process.exitCode = exit;
		await fs.rm(dir, { recursive: true, force: true });
	}
}
function compile(dir) {
	const files = ts.sys.readDirectory(path.join(dir, 'src'), ['.ts']);
	const program = ts.createProgram(files, {
		noEmit: true,
		strict: true,
		skipLibCheck: true,
		target: ts.ScriptTarget.ES2022,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		customConditions: ['svelte'],
		paths: {
			'@azure-net/kit': [path.join(kit, 'dist/index.d.ts')],
			'@azure-net/kit/*': [path.join(kit, 'dist/*')],
			'#contexts/*': [path.join(dir, 'src/app/Contexts/*')],
			'#applicationCore/*': [path.join(dir, 'src/app/ApplicationCore/*')],
			'#presentation/*': [path.join(dir, 'src/app/Presentation/*')]
		}
	});
	const diagnostics = ts.getPreEmitDiagnostics(program);
	assert.equal(
		diagnostics.length,
		0,
		ts.formatDiagnosticsWithColorAndContext(diagnostics, {
			getCurrentDirectory: () => dir,
			getCanonicalFileName: (f) => f,
			getNewLine: () => '\n'
		})
	);
}

test('generated router shares provide types across flat group files', async () => {
	await fixture(async ({ dir, write }) => {
		await write('src/routes/(public)/catalog/(nested)/[id]/+page.svelte', '');
		await generateRoutes();
		const contextPath = 'src/bootstrap/Routes/Context.ts';
		const context = (await fs.readFile(contextPath, 'utf8')).replace('() => ({})', '() => ({ authenticated: true })');
		await write(contextPath, context);
		const groupPath = 'src/bootstrap/Routes/Public/Routes.ts';
		const group = (await fs.readFile(groupPath, 'utf8')).replace('pages: [', 'access: ({ authenticated }) => authenticated,\n pages: [');
		await write(groupPath, group);
		await write(
			'src/Test.ts',
			`import { router } from './bootstrap/Routes/Router';
router.href('/catalog/[id]', { id: '1' });
// @ts-expect-error unknown route
router.href('/missing');
// @ts-expect-error required parameter
router.href('/catalog/[id]');
`
		);
		compile(dir);
		await write('src/routes/(public)/catalog/(nested)/new/+page.svelte', '');
		await generateRoutes();
		assert.equal(await fs.readFile(contextPath, 'utf8'), context);
		compile(dir);
	});
});
for (const mode of ['raw', 'simple', 'wrapped'])
	test(`CRUD feature + CompositionRoot + interface presenter typechecks (${mode})`, async () => {
		await fixture(async ({ dir, write }) => {
			await write('azure-net.config.ts', `export default {appBoundaries:['Admin']};`);
			if (mode !== 'raw') {
				prompts.inject(['Api', 'Api', mode === 'wrapped']);
				await createResponse();
			}
			prompts.inject([mode === 'raw' ? 'Api' : 'ApiDatasource', ...(mode === 'raw' ? [false] : ['ApiResponse']), true]);
			await createDatasource();
			prompts.inject(['Schema', 'en', true]);
			await createSchema();
			await generateFeature({
				crud: true,
				context: 'Orders',
				aggregate: 'Order',
				datasource: 'ApiDatasource',
				composition: true,
				boundary: 'Admin',
				scope: 'Checkout',
				validators: true,
				idType: 'number'
			});
			assert.equal(process.exitCode || 0, 0);
			const aggregate = 'src/app/Contexts/Orders/Order';
			const repository = await fs.readFile(aggregate + '/Infrastructure/Repositories/OrderRepository.ts', 'utf8');
			assert.match(repository, /import type \{ IApiDatasource \}/);
			assert.doesNotMatch(repository, /'getData' in|res\.data|res: \{/);
			assert.equal(repository.match(/\.then\(\(res\) => res\.getData\(\)\)/g)?.length, 5);
			assert.match(repository, /encodeURIComponent\(id\)/);
			for (const layer of ['Resources', 'DTO', 'Ports', 'Enums']) {
				assert.match(await fs.readFile(aggregate + '/Domain/index.ts', 'utf8'), new RegExp(`from ['"]\\./${layer}['"]`));
			}
			for (const [folder, names] of [
				['Commands', ['CreateOrderCommand', 'UpdateOrderCommand']],
				['Queries', ['OrderCollectionQuery']]
			]) {
				assert.match(await fs.readFile(aggregate + '/Domain/DTO/index.ts', 'utf8'), new RegExp(`from ['"]\\./${folder}['"]`));
				for (const name of names) {
					await fs.access(`${aggregate}/Domain/DTO/${folder}/${name}.ts`);
					assert.match(await fs.readFile(`${aggregate}/Domain/DTO/${folder}/index.ts`, 'utf8'), new RegExp(`from ['"]\\./${name}['"]`));
					await assert.rejects(fs.access(`${aggregate}/Domain/DTO/${name}.ts`), { code: 'ENOENT' });
				}
			}
			for (const directory of ['Infrastructure', 'Infrastructure/Repositories', 'Application', 'Application/UseCases']) {
				await assert.rejects(fs.access(`${aggregate}/${directory}/index.ts`), { code: 'ENOENT' });
			}
			const usecases = await fs.readFile(aggregate + '/Application/UseCases/OrderUseCases.ts', 'utf8');
			assert.match(usecases, /export type IOrderUseCases = IOrderRepository/);
			const presenter = await fs.readFile('src/app/Presentation/Admin/Scopes/Checkout/OrderPresenter.ts', 'utf8');
			assert.match(presenter, /useCases: IOrderUseCases/);
			assert.match(presenter, /CreateOrderCommandValidator.validateAndThrow\(command\)/);
			assert.match(presenter, /UpdateOrderCommandValidator.validateAndThrow\(command\)/);
			assert.doesNotMatch(presenter, /\.from\(|\.toJson\(/);
			const validator = await fs.readFile('src/app/Presentation/Admin/Scopes/Checkout/Validators/CreateOrderCommandValidator.ts', 'utf8');
			assert.match(validator, /extends Schema<ICreateOrderCommand>/);
			assert.match(validator, /protected rules\(\): ValidationRules<ICreateOrderCommand>/);
			assert.match(validator, /@azure-net\/kit\/validation/);
			const binding = await fs.readFile('src/app/Presentation/Admin/Scopes/Checkout/index.ts', 'utf8');
			assert.match(binding, /resolve\(\)\.OrderUseCases/);
			assert.doesNotMatch(presenter, /RegisterProvider|CompositionRoot|ApplicationProvider/);
			assert.equal(
				await fs.access(aggregate + '/Application/UseCases/index.ts').then(
					() => true,
					() => false
				),
				false
			);
			compile(dir);
			prompts.inject(['Orders', 'Order', 'OrderRepository', 'health', 'get', '/health', 'void', 'None']);
			await generateRepositoryMethod();
			assert.match(await fs.readFile(aggregate + '/Domain/Ports/OrderRepository.ts', 'utf8'), /health\(\): Promise<void>/);
			assert.equal(await fs.readFile(aggregate + '/Application/UseCases/OrderUseCases.ts', 'utf8'), usecases);
			await write(
				'src/mirrorCheck.ts',
				"import {OrderUseCases} from './app/Contexts/Orders/Order/Application/UseCases/OrderUseCases'; declare const service:OrderUseCases;const result: Promise<void>=service.health();"
			);
			compile(dir);
			await generateFeature({
				context: 'Orders',
				aggregate: 'Shipment',
				datasource: 'ApiDatasource',
				composition: true,
				boundary: 'Admin',
				scope: 'Checkout',
				presenter: true
			});
			compile(dir);
			const composition = await fs.readFile('src/app/Contexts/Orders/Composition.ts', 'utf8');
			assert.match(composition, /OrderUseCases:/);
			assert.match(composition, /ShipmentUseCases:/);
			await wireComposition({ context: 'Orders', aggregate: 'Order', repository: 'OrderRepository', datasource: 'ApiDatasource' });
			assert.equal(await fs.readFile('src/app/Contexts/Orders/Composition.ts', 'utf8'), composition);
			await assert.rejects(
				() => generateFeature({ crud: true, context: 'Orders', aggregate: 'Order', datasource: 'ApiDatasource', composition: true }),
				/overwrite/
			);
			assert.equal(await fs.readFile('src/app/Contexts/Orders/Composition.ts', 'utf8'), composition);
		});
	});

const input = { context: 'Orders', aggregate: 'Order', repository: 'OrderRepository', datasource: 'ApiDatasource' };
test('multiple HTTP sources compose without provider or response collisions', async () => {
	await fixture(async ({ dir }) => {
		for (const [index, name] of ['Api', 'Billing'].entries()) {
			prompts.inject([...(index ? ['__new__'] : []), name, true, 'Api', true, true]);
			await createDatasource();
			const root = `src/app/ApplicationCore/Http/${name}Datasource`;
			assert.match(await fs.readFile(`${root}/Datasource.ts`, 'utf8'), /from '\.\/ApiResponse'/);
			assert.match(await fs.readFile(`${root}/HttpProvider.ts`, 'utf8'), new RegExp(`key: '${name}DatasourceHttpProvider'`));
			await generateFeature({ context: 'Orders', aggregate: name, datasource: `${name}Datasource`, composition: true, presenter: false });
		}
		const file = 'src/app/Contexts/Orders/Composition.ts';
		const composition = await fs.readFile(file, 'utf8');
		for (const name of ['Api', 'Billing']) {
			assert.match(
				composition,
				new RegExp(`import \\{ HttpProvider as ${name}HttpProvider \\} from '#applicationCore/Http/${name}Datasource'`)
			);
			assert.match(composition, new RegExp(`${name}HttpProvider\\.${name}Datasource`));
			await wireComposition({ context: 'Orders', aggregate: name, repository: `${name}Repository`, datasource: `${name}Datasource` });
		}
		assert.equal(await fs.readFile(file, 'utf8'), composition);
		compile(dir);
	});
});

test('composition merge preserves source, custom registrations, comments and rejects ambiguous AST', () => {
	const original = `import { CompositionRoot } from '@azure-net/kit';
export const OrdersContext = new CompositionRoot({
 dependsOn: { Other },
 register: ({ Other }) => {
  const keep = Other;
  return {
   // preserve my registration
   Custom: () => keep,
  };
 }
});`;
	const merged = mergeComposition(original, input);
	assert.match(merged, /preserve my registration/);
	assert.match(merged, /Custom: \(\) => keep/);
	assert.match(merged, /HttpProvider/);
	assert.equal(ts.transpileModule(merged, { reportDiagnostics: true }).diagnostics.length, 0);
	for (const source of [
		original.replace('return {', 'return condition ? {').replace('};', '} : {};'),
		original.replace('Custom: () => keep,', '...services,'),
		original.replace('dependsOn: { Other }', 'dependsOn: getDependencies()'),
		original.replace('Custom: () => keep,', 'OrderUseCases: () => custom(),'),
		original.replace('dependsOn: { Other }', 'dependsOn: { Other, ApiHttpProvider: Another }')
	])
		assert.throws(() => mergeComposition(source, input));
	assert.equal(mergeComposition(merged, input), merged);
});

test('declarative spec supports custom routes and method DTOs; invalid spec does not write sources', async () => {
	await fixture(async ({ write }) => {
		prompts.inject(['Api', false, true]);
		await createDatasource();
		await write(
			'feature.json',
			JSON.stringify({
				context: 'Identity',
				aggregate: 'Auth',
				datasource: 'ApiDatasource',
				composition: false,
				presenter: false,
				types: [
					{ name: 'ILoginResource', layer: 'Resources', fields: { token: 'string' } },
					{ name: 'ILoginCommand', layer: 'DTO', fields: { email: 'string', password: 'string' } }
				],
				methods: [{ name: 'login', httpMethod: 'post', route: '/auth/login', response: 'ILoginResource', body: 'ILoginCommand' }]
			})
		);
		await generateFeature({ spec: 'feature.json' });
		const code = await fs.readFile('src/app/Contexts/Identity/Auth/Infrastructure/Repositories/AuthRepository.ts', 'utf8');
		assert.match(code, /login\(command: ILoginCommand\)/);
		assert.match(code, /http.post\(`\/auth\/login`/);
		await assert.rejects(
			() =>
				generateFeature({
					context: 'Bad',
					aggregate: 'Bad',
					datasource: 'ApiDatasource',
					composition: false,
					presenter: false,
					methods: [{ name: 'constructor', httpMethod: 'get', route: '/x', response: 'string' }]
				}),
			/method/
		);
		assert.equal(
			await fs.access('src/app/Contexts/Bad').then(
				() => true,
				() => false
			),
			false
		);
	});
});

test('feature supports simultaneous query/body and cross-referenced DTO fields with strict checking', async () => {
	await fixture(async ({ dir, write }) => {
		prompts.inject(['Api', false, true]);
		await createDatasource();
		await generateFeature({
			context: 'Identity',
			aggregate: 'Login',
			datasource: 'ApiDatasource',
			composition: true,
			boundary: 'Public',
			scope: 'Identity',
			types: [
				{ name: 'ILoginResource', layer: 'Resources', fields: { token: 'string', profile: 'IProfileResource' } },
				{ name: 'IProfileResource', layer: 'Resources', fields: { id: 'number' } },
				{ name: 'ILoginCommand', layer: 'DTO', fields: { username: 'string', 'filter?': 'ILoginQuery', 'profile?': 'IProfileResource' } },
				{ name: 'ILoginQuery', layer: 'DTO', fields: { 'remember?': 'boolean', 'command?': 'ILoginCommand' } }
			],
			methods: [
				{ name: 'login', httpMethod: 'post', route: '/auth/login', response: 'ILoginResource', query: 'ILoginQuery', body: 'ILoginCommand' }
			]
		});
		const repository = await fs.readFile('src/app/Contexts/Identity/Login/Infrastructure/Repositories/LoginRepository.ts', 'utf8');
		assert.match(repository, /login\(params: ILoginQuery, command: ILoginCommand\)/);
		assert.match(repository, /query.toSearchParams\(params\), json: command/);
		compile(dir);
	});
});

test('malformed spec is rejected before creating aggregate files', async () => {
	await fixture(async () => {
		prompts.inject(['Api', false, true]);
		await createDatasource();
		for (const invalid of [
			{ idType: 'uuid' },
			{ methods: [{ name: 'get', httpMethod: 'get', route: '/x' }] },
			{ methods: [{ name: 'get', httpMethod: 'get', route: '/x', response: 'string; console.log(1)' }] },
			{ types: [{ name: 'IBad', layer: 'Enums', fields: {} }] },
			{ types: [{ name: 'IBadResource', layer: 'Resources', fields: { x: 42 } }] },
			{ types: [{ name: 'IBadResource', layer: 'Resources', fields: { x: 'IUnspecified' } }] },
			{ types: {} },
			{ composition: 'yes' },
			{ methods: [{ name: 'get', httpMethod: 'get', route: '/x', response: 'IBadResource', body: 'IBadCommand' }] }
		]) {
			await assert.rejects(() =>
				generateFeature({
					context: 'Invalid',
					aggregate: 'Bad',
					datasource: 'ApiDatasource',
					composition: false,
					presenter: false,
					...invalid
				})
			);
			assert.equal(
				await fs.access('src/app/Contexts/Invalid').then(
					() => true,
					() => false
				),
				false
			);
		}
	});
});

test('interactive custom feature pipeline selects an aggregate and produces compilable classes', async () => {
	await fixture(async ({ dir, write }) => {
		await write('azure-net.config.ts', "export default {appBoundaries:['Public']};");
		await fs.mkdir('src/app/Presentation/Public/Scopes', { recursive: true });
		prompts.inject(['Api', false, true]);
		await createDatasource();
		const { default: interactiveFeature } = await import('../dist/generate/feature/interactiveFeature.js');
		prompts.inject([
			'__create__',
			'Identity',
			'__create__',
			'Auth',
			false,
			['Resources', 'Commands'],
			'IAuthResource',
			'ILoginCommand',
			'Auth',
			'ApiDatasource',
			1,
			'login',
			'post',
			'/auth/login',
			'IAuthResource',
			'None',
			'ILoginCommand',
			true,
			'',
			'Public',
			'__create__',
			'Identity',
			'actions',
			false
		]);
		await interactiveFeature();
		assert.deepEqual(prompts._injected, []);
		assert.equal(process.exitCode || 0, 0);
		compile(dir);
	});
});

test('manual composition pauses generation before any presenter is created', async () => {
	await fixture(async () => {
		prompts.inject(['Api', false, true]);
		await createDatasource();
		prompts.inject([false, false]);
		await generateFeature({ context: 'Catalog', aggregate: 'Product', datasource: 'ApiDatasource', boundary: 'Public', scope: 'Catalog' });
		assert.equal(
			await fs.access('src/app/Contexts/Catalog/Composition.ts').then(
				() => true,
				() => false
			),
			false
		);
		assert.equal(
			await fs.access('src/app/Presentation/Public/Scopes/Catalog/ProductPresenter.ts').then(
				() => true,
				() => false
			),
			false
		);
		assert.equal(
			await fs.access('src/app/Contexts/Catalog/Product/Infrastructure/Repositories/ProductRepository.ts').then(
				() => true,
				() => false
			),
			true
		);
	});
});

test('explicit datasource and HttpProvider registrations are validated', async () => {
	await fixture(async ({ write }) => {
		await assert.rejects(
			() =>
				generateFeature({ context: 'Orders', aggregate: 'Order', datasource: 'MissingDatasource', composition: false, presenter: false }),
			/Datasource file not found/
		);
		await write('src/app/ApplicationCore/Http/BrokenDatasource/Datasource.ts', 'export class BrokenDatasource {}');
		await assert.rejects(
			() =>
				generateFeature({ context: 'Orders', aggregate: 'Order', datasource: 'BrokenDatasource', composition: false, presenter: false }),
			/interface IBrokenDatasource/
		);
		prompts.inject(['Api', false, true]);
		await createDatasource();
		const provider = 'src/app/ApplicationCore/Http/ApiDatasource/HttpProvider.ts';
		const text = await fs.readFile(provider, 'utf8');
		await fs.writeFile(provider, text.replace('ApiDatasource: ()', 'OtherDatasource: ()'));
		await assert.rejects(
			() => wireComposition({ context: 'Orders', aggregate: 'Order', repository: 'OrderRepository', datasource: 'ApiDatasource' }),
			/does not statically register/
		);
		assert.equal(
			await fs.access('src/app/Contexts/Orders/Composition.ts').then(
				() => true,
				() => false
			),
			false
		);
	});
});

test('domain barrels include nested resources and preserve existing exports idempotently', async () => {
	await fixture(async ({ write }) => {
		const domain = 'src/app/Contexts/Content/Page/Domain';
		await write(`${domain}/index.ts`, "// Keep custom domain exports\nexport * from './Custom';\n");
		await write(`${domain}/Custom.ts`, 'export interface ICustom {}');
		await write(`${domain}/Resources/PageResource/Blocks/TextBlock.ts`, 'export interface ITextBlock {}');
		await ensureDomainScaffold('Content', 'Page');
		await generateIndexes();
		const files = [
			'index.ts',
			'Resources/index.ts',
			'Resources/PageResource/index.ts',
			'Resources/PageResource/Blocks/index.ts',
			'DTO/index.ts',
			'DTO/Commands/index.ts',
			'DTO/Queries/index.ts',
			'Ports/index.ts'
		];
		const first = await Promise.all(files.map((file) => fs.readFile(`${domain}/${file}`, 'utf8')));
		assert.match(first[0], /Keep custom domain exports/);
		assert.match(first[0], /\.\/Custom/);
		assert.match(first[0], /\.\/Resources/);
		assert.match(first[1], /\.\/PageResource/);
		assert.match(first[2], /\.\/Blocks/);
		assert.match(first[3], /\.\/TextBlock/);
		await ensureDomainScaffold('Content', 'Page');
		await generateIndexes();
		assert.deepEqual(await Promise.all(files.map((file) => fs.readFile(`${domain}/${file}`, 'utf8'))), first);
	});
});

test('interactive domain generation separates commands and queries', async () => {
	await fixture(async () => {
		prompts.inject([
			['Resources', 'Commands', 'Queries'],
			'IPageResource',
			'ICreatePageCommand,IUpdatePageCommand',
			'IPageCollectionQuery'
		]);
		await generateDomain({ contextName: 'Content', aggregateName: 'Page' });
		const domain = 'src/app/Contexts/Content/Page/Domain';
		await fs.access(`${domain}/DTO/Commands/CreatePageCommand.ts`);
		await fs.access(`${domain}/DTO/Commands/UpdatePageCommand.ts`);
		await fs.access(`${domain}/DTO/Queries/PageCollectionQuery.ts`);
		assert.match(await fs.readFile(`${domain}/DTO/index.ts`, 'utf8'), /\.\/Commands/);
		assert.match(await fs.readFile(`${domain}/index.ts`, 'utf8'), /\.\/DTO/);
	});
});

test('repository methods use getData directly and encode path segments for all HTTP operations', () => {
	for (const httpMethod of ['get', 'post', 'put', 'patch', 'delete']) {
		const code = buildRepositoryMethodCode({
			name: 'execute',
			httpMethod,
			route: '/pages/{id}',
			response: { type: 'IPageResource', kind: 'domain', layer: 'Resources' },
			params: { id: 'string' },
			queryType: null,
			bodyType: httpMethod === 'get' ? null : { name: 'ICreatePageCommand', layer: 'DTO' }
		});
		assert.match(code, /\.then\(\(res\) => res\.getData\(\)\)/);
		assert.match(code, /encodeURIComponent\(id\)/);
		assert.doesNotMatch(code, /res\.data| in res|res: /);
	}
});

test('validator rules resolve inherited DTO fields, enums, nullable objects and arrays', () =>
	fixture(async ({ dir, write }) => {
		const { validatorRules } = await import('../dist/generate/validator/validatorRules.js');
		const root = path.join(dir, 'src/app/Contexts/Catalog/Publication/Domain');
		await write(
			path.join(root, 'index.ts'),
			`export enum StatusEnum { Draft = 'draft', Published = 'published' }
export interface IBase { title: string }
export interface ICommand extends IBase { enabled?: boolean; parent: string | null; tags: string[]; status: StatusEnum; nested: {count: number; note?: string} | null; choice: 'a' | 'b'; values: Record<string, number>; }`
		);
		const values = new Set();
		const generated = validatorRules('ICommand', root, ['ICommand'], values);
		assert.match(generated, /r.optional\(\)/);
		assert.match(generated, /r.nullable\(\)/);
		assert.match(generated, /r.array\(\[r.string\(\)\]\)/);
		assert.ok(values.has('StatusEnum'));
		await write(
			path.join(dir, 'src/CommandValidator.ts'),
			`import { Validator, rules as r, type ValidationRules } from '@azure-net/kit/validation';
import { StatusEnum, type ICommand } from './app/Contexts/Catalog/Publication/Domain';
export class CommandValidator extends Validator<ICommand> {protected rules(): ValidationRules<ICommand> { return ${generated}; }}`
		);
		compile(dir);
	}));

test('validator-from-type fills class rules, inherited keys and preserves custom rules', () =>
	fixture(async ({ dir, write }) => {
		const { default: generateRules } = await import('../dist/generate/validator/updateValidator.js');
		await write('azure-net.config.ts', `export default {appBoundaries:['Admin']};`);
		await write(
			'src/app/Contexts/Catalog/Publication/Domain/index.ts',
			`export enum StateEnum { Active='active', Hidden='hidden' }\nexport interface IBase { title: string }\nexport interface ICommand extends IBase { count?: number; state: StateEnum }`
		);
		const file = 'src/app/Presentation/Admin/Scopes/Catalog/Validators/CommandValidator.ts';
		await write(
			file,
			`import { Validator, rules as r, type ValidationRules } from '@azure-net/kit/validation';
import type { ICommand } from '#contexts/Catalog/Publication/Domain';
export class CommandValidator extends Validator<ICommand> { protected rules(): ValidationRules<ICommand> { return {title:[r.string(),r.minLength(3)]}; } }`
		);
		prompts.inject(['Admin', 'Catalog', 'CommandValidator.ts']);
		await generateRules();
		const result = await fs.readFile(file, 'utf8');
		assert.match(result, /"count": \[r.optional\(\), r.number\(\)\]/);
		assert.match(result, /r.minLength\(3\)/);
		assert.match(result, /import \{ StateEnum \}/);
		assert.doesNotMatch(result, /rules.required/);
		compile(dir);
		prompts.inject(['Admin', 'Catalog', 'CommandValidator.ts']);
		await generateRules();
		assert.equal(await fs.readFile(file, 'utf8'), result);
	}));

test('actual CLI: empty context and aggregate accept CRUD, scoped validators and another aggregate', async () => {
	await fixture(async ({ dir, write }) => {
		const { execFileSync } = await import('node:child_process');
		const pkg = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
		const bin = fileURLToPath(new URL('../' + pkg.bin['azure-net'], import.meta.url));
		const run = (...args) => execFileSync(process.execPath, [bin, 'generate', ...args], { encoding: 'utf8', stdio: 'pipe' });
		await write('azure-net.config.ts', "export default {appBoundaries:['Admin']};");
		run('context', 'sales-orders');
		const context = 'src/app/Contexts/SalesOrders';
		const root = context + '/Order';
		const read = (file) => fs.readFile(file, 'utf8');
		run('aggregate', 'Order', '--context', 'SalesOrders');
		assert.deepEqual(await fs.readdir(root + '/Infrastructure/Repositories'), []);
		compile(dir);
		run('contract', 'UserResource', '--context', 'Identity');
		await fs.access('src/app/Contexts/SharedKernel/Contracts/Identity/UserResource.ts');
		prompts.inject(['Api', false, true, 'BaseValidator', 'en', true]);
		await createDatasource();
		await createSchema();
		const args = [
			'feature',
			'--crud',
			'--context',
			'SalesOrders',
			'--aggregate',
			'Order',
			'--route',
			'/orders',
			'--datasource',
			'ApiDatasource',
			'--boundary',
			'Admin',
			'--scope',
			'Orders',
			'--auto-compose',
			'--validators'
		];
		run(...args);
		const composition = await read(context + '/Composition.ts');
		assert.match(composition, /OrderUseCases:/);
		const repo = await read(root + '/Infrastructure/Repositories/OrderRepository.ts');
		for (const method of ['create', 'collection', 'resource', 'destroy', 'update']) assert.ok(repo.includes(method + '('));
		assert.match(await read('src/app/Presentation/Admin/Scopes/Orders/OrderPresenter.ts'), /CreateOrderCommandValidator/);
		run('aggregate', 'Shipment', '--context', 'SalesOrders');
		run('context', 'SalesOrders');
		assert.equal(await read(context + '/Composition.ts'), composition);
		assert.throws(() => run(...args), /overwrite/);
		compile(dir);
	});
});

test('generating domain categories normalizes names and does not publish private files', async () => {
	await fixture(async ({ write, dir }) => {
		const root = 'src/app/Contexts/Content/Page/Domain';
		await write(root + '/Resources/Private.ts', 'export const hidden = 1;');
		prompts.inject([
			['Resources', 'Commands', 'Queries', 'Types', 'Enums', 'Ports'],
			'User, Identity, Image, IInvoiceResource',
			'CreateUser',
			'UserCollection',
			'UserKey',
			'Status',
			'PermissionRepository'
		]);
		await generateDomain({ contextName: 'Content', aggregateName: 'Page' });
		for (const file of [
			'Resources/UserResource',
			'Resources/IdentityResource',
			'Resources/ImageResource',
			'Resources/InvoiceResource',
			'DTO/Commands/CreateUserCommand',
			'DTO/Queries/UserCollectionQuery',
			'Types/UserKey',
			'Enums/StatusEnum',
			'Ports/PermissionRepository'
		])
			await fs.access(root + '/' + file + '.ts');
		assert.doesNotMatch(await fs.readFile(root + '/Resources/index.ts', 'utf8'), /Private/);
		await write(
			'src/check.ts',
			"import type { IUserResource,IIdentityResource,IImageResource,IInvoiceResource,ICreateUserCommand,IUserCollectionQuery,UserKey,StatusEnum,IPermissionRepository } from './app/Contexts/Content/Page/Domain';"
		);
		compile(dir);
	});
});

test('domain-indexes handles a resource file alongside a same-named folder', async () => {
	await fixture(async ({ write, dir }) => {
		const root = 'src/app/Contexts/Content/Page/Domain/Resources';
		await write(root + '/PageResource.ts', 'export interface IPageResource {}');
		await write(root + '/PageResource/Block.ts', 'export interface IBlock {}');
		await generateIndexes();
		const file = root + '/index.ts';
		const index = await fs.readFile(file, 'utf8');
		assert.match(index, /PageResource\/index/);
		await generateIndexes();
		assert.equal(await fs.readFile(file, 'utf8'), index);
		await write('src/check.ts', "import type {IPageResource,IBlock} from './app/Contexts/Content/Page/Domain';");
		compile(dir);
	});
});

test('duplicate domain names and cancellation cannot leave partial files', async () => {
	await fixture(async () => {
		for (const answers of [
			[['Resources'], 'User,IUser'],
			[['Resources', 'Ports'], 'User', 'UserResource'],
			[['Types'], 'Index']
		]) {
			prompts.inject(answers);
			await assert.rejects(generateDomain({ contextName: 'Content', aggregateName: 'Page' }), /Duplicate|reserved/);
		}
		for (const answers of [[new Error('cancel')], [['Resources', 'Commands'], 'Page', new Error('cancel')]]) {
			prompts.inject(['__create__', 'Shop', '__create__', 'Book', ...answers]);
			await generateDomain();
		}
		await assert.rejects(fs.access('src'), { code: 'ENOENT' });
	});
});

test('CRUD preflight rejects missing validators, mixed options and dynamic composition before writing', async () => {
	await fixture(async ({ write }) => {
		prompts.inject(['Api', false, true]);
		await createDatasource();
		const options = { crud: true, context: 'Sales', aggregate: 'Item', composition: true, datasource: 'ApiDatasource' };
		await assert.rejects(generateFeature({ ...options, validators: true }), /validator/);
		await assert.rejects(generateFeature({ ...options, methods: [] }), /CRUD/);
		await write('src/app/Contexts/Sales/Composition.ts', 'export const SalesContext = factory();');
		await assert.rejects(generateFeature(options), /Composition/);
		await assert.rejects(fs.access('src/app/Contexts/Sales/Item'), { code: 'ENOENT' });
	});
});

test('interactive CRUD uses route and numeric identifier without individual method prompts', async () => {
	await fixture(async ({ dir }) => {
		const { default: interactive } = await import('../dist/generate/feature/interactiveFeature.js');
		prompts.inject(['Api', false, true, '__create__', 'Catalog', '__create__', 'Book', true, '/books', 'number', 'ApiDatasource', true]);
		await createDatasource();
		await interactive({ presenter: false });
		assert.deepEqual(prompts._injected, []);
		const repo = await fs.readFile('src/app/Contexts/Catalog/Book/Infrastructure/Repositories/BookRepository.ts', 'utf8');
		assert.match(repo, /resource\(id: number\)/);
		assert.match(repo, /\/books/);
		compile(dir);
	});
});

test('cancel CRUD at composition or scope without writing feature files', async () => {
	await fixture(async () => {
		prompts.inject(['Api', false, true]);
		await createDatasource();
		for (const answers of [[new Error('cancel')], [true, '__create__', new Error('cancel')]]) {
			prompts.inject(answers);
			await generateFeature({ crud: true, context: 'Catalog', aggregate: 'Item', datasource: 'ApiDatasource', boundary: 'Public' });
			assert.deepEqual(prompts._injected, []);
			assert.deepEqual(await fs.readdir('src/app'), ['ApplicationCore']);
		}
	});
});

test('separate CLI steps, implicit mirror constructor, typed raw responses, full composition and runtime delegation', async () => {
	await fixture(async ({ dir, write }) => {
		const { execFileSync } = await import('node:child_process');
		const pkg = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
		const bin = fileURLToPath(new URL('../' + pkg.bin['azure-net'], import.meta.url));
		const run = (...args) =>
			execFileSync(process.execPath, [bin, 'generate', ...args], { encoding: 'utf8', stdio: 'pipe', timeout: 15000 });
		const base = ['--context', 'Library', '--aggregate', 'Book'];
		const root = 'src/app/Contexts/Library/Book';
		const uc = root + '/Application/UseCases/BookUseCases.ts';
		const repo = root + '/Infrastructure/Repositories/BookRepository.ts';
		const read = (file) => fs.readFile(file, 'utf8');
		prompts.inject(['Api', false, true]);
		await createDatasource();
		run('repository', 'Book', ...base, '--datasource', 'ApiDatasource', '--methods', '[]', '--no-use-cases');
		run('use-cases', 'Book', ...base);
		const original = await read(uc);
		assert.match(original, /extends ClassMirror.of<IBookRepository>\(\) \{\}/);
		assert.doesNotMatch(original, /constructor|declare /);
		const add = (name, ...args) => run('repository-method', name, ...base, '--repository', 'Book', ...args);
		add('book', '--http', 'GET', '--route', '/books/{slug}/pages/{page}', '--params', '{"page":"number"}', '--response', 'string');
		add('upload', '--http', 'post', '--route', '/books/{id}', '--body', 'FormData', '--response-format', 'text');
		add('download', '--http', 'get', '--route', '/download', '--response-format', 'blob');
		add('binary', '--http', 'get', '--route', '/bytes', '--response-format', 'arrayBuffer');
		assert.equal(await read(uc), original);
		run('composition', '--context', 'Library', '--all');
		const composition = 'src/app/Contexts/Library/Composition.ts';
		const content = await read(composition);
		assert.match(content, /BookUseCases: /);
		run('composition', '--context', 'Library', '--all');
		assert.equal(await read(composition), content);
		await write(
			'src/check.ts',
			`import {BookUseCases} from './app/Contexts/Library/Book/Application/UseCases/BookUseCases';
 import type { IBookRepository } from './app/Contexts/Library/Book/Domain/Ports/BookRepository';
 declare const repo: IBookRepository;
 const service=new BookUseCases(repo);
 const a:Promise<string>=service.book('x',1);
 const b:Promise<string>=service.upload('id',new FormData());
 const c:Promise<Blob>=service.download();
 const d:Promise<ArrayBuffer>=service.binary();
 // @ts-expect-error missing repository
 new BookUseCases();
 // @ts-expect-error numeric page
 service.book('x','1');`
		);
		compile(dir);
		const js = async (file) =>
			ts.transpileModule(await read(file), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
				.outputText;
		const { pathToFileURL } = await import('node:url');
		await write(
			'mirror.mjs',
			(await js(uc)).replace('@azure-net/kit/tools', pathToFileURL(path.join(kit, 'dist/tools/class-mirror/index.js')).href)
		);
		await write('repository.mjs', await js(repo));
		const { BookUseCases } = await import(pathToFileURL(dir + '/mirror.mjs').href);
		const { BookRepository } = await import(pathToFileURL(dir + '/repository.mjs').href);
		const service = new BookUseCases(
			new BookRepository({
				request: async (cb) => ({ getData: () => cb({ http: { get: (url) => url } }) }),
				http: { post: async (url, options) => ({ data: options.body.get('title') }) }
			})
		);
		assert.equal(await service.book('a/b ?', 3), '/books/a%2Fb%20%3F/pages/3');
		const data = new FormData();
		data.set('title', 'example');
		assert.equal(await service.upload('x', data), 'example');
	});
});

test('method name and parameter conflicts rejected before generation', async () => {
	const { parseMethod } = await import('../dist/generate/repository/RepositoryMethods.js');
	const input = { name: 'read', route: '/users', httpMethod: 'get', response: 'string' };
	for (const name of ['datasource', 'then', 'constructor', 'prototype', 'toString', 'useCases'])
		assert.throws(() => parseMethod({ ...input, name }));
	for (const route of ['/x/{bad-name}', '/x/{query}', '/x/{params}', '/{id', '//foo', '/{class}'])
		assert.throws(() => parseMethod({ ...input, route }));
	assert.throws(() => parseMethod({ ...input, body: 'FormData' }));
	assert.throws(() => parseMethod({ ...input, params: { x: 'number' } }));
	assert.equal(parseMethod({ ...input, name: 'delete' }).name, 'delete');
});

test('composition checks exports and repairs missing registration imports', async () => {
	const { httpProviderHasDatasource } = await import('../dist/generate/composition/CompositionEditor.js');
	const provider = 'const HttpProvider=new CompositionRoot({register:()=>({ApiDatasource:()=>new ApiDatasource()})});';
	assert.equal(httpProviderHasDatasource(provider, 'ApiDatasource'), false);
	assert.equal(httpProviderHasDatasource(provider + 'export {HttpProvider};', 'ApiDatasource'), true);
	const original = mergeComposition('', input);
	assert.throws(() => mergeComposition(original.replace('export const', 'const'), input));
	const repaired = mergeComposition(original.slice(original.indexOf('export const')), input);
	assert.match(repaired, /import \{ CompositionRoot \}/);
	assert.equal(mergeComposition(repaired, input), repaired);
});

test('method generation rejects conflicting type imports without partial edits', async () => {
	await fixture(async ({ write }) => {
		prompts.inject(['Api', false, true]);
		await createDatasource();
		await generateFeature({ context: 'Shop', aggregate: 'Item', datasource: 'ApiDatasource', composition: true, presenter: false });
		const root = 'src/app/Contexts/Shop/Item';
		const port = root + '/Domain/Ports/ItemRepository.ts';
		const repo = root + '/Infrastructure/Repositories/ItemRepository.ts';
		const original = await fs.readFile(repo, 'utf8');
		const changed = "import type { IFilterQuery } from 'different';\n" + (await fs.readFile(port, 'utf8'));
		await write(port, changed);
		await write(root + '/Domain/DTO/Queries/FilterQuery.ts', 'export interface IFilterQuery {}');
		await assert.rejects(
			generateRepositoryMethod({
				context: 'Shop',
				aggregate: 'Item',
				repository: 'Item',
				method: { name: 'find', route: '/search', httpMethod: 'get', query: 'IFilterQuery', response: 'IItemResource[]' }
			}),
			/collision/
		);
		assert.equal(await fs.readFile(repo, 'utf8'), original);
		assert.equal(await fs.readFile(port, 'utf8'), changed);
	});
});

test('inline DTO creation is deferred until the last prompt, including for manual UseCases', async () => {
	await fixture(async ({ dir, write }) => {
		prompts.inject(['Api', false, true]);
		await createDatasource();
		await generateFeature({ context: 'Shop', aggregate: 'Item', datasource: 'ApiDatasource', composition: true, presenter: false });
		const root = 'src/app/Contexts/Shop/Item';
		const uc = root + '/Application/UseCases/ItemUseCases.ts';
		const manual = 'export class ItemUseCases { constructor(readonly repository: object) {} custom() { return 1; } }';
		await write(uc, manual);
		const args = { context: 'Shop', aggregate: 'Item', repository: 'Item' };
		const answers = ['updateStatus', 'patch', '/items/{id}/status', 'number', 'Create new', 'Status', 'Create new', 'Status'];
		prompts.inject([...answers, new Error('cancel')]);
		await generateRepositoryMethod(args);
		await assert.rejects(fs.access(root + '/Domain/Resources/StatusResource.ts'), { code: 'ENOENT' });
		prompts.inject([...answers, 'Create new', 'Status']);
		await generateRepositoryMethod(args);
		assert.equal(await fs.readFile(uc, 'utf8'), manual);
		assert.match(
			await fs.readFile(root + '/Infrastructure/Repositories/ItemRepository.ts', 'utf8'),
			/updateStatus\(id: number, params: IStatusQuery, command: IStatusCommand\)/
		);
		compile(dir);
	});
});

test('raw formats and FormData also compile with presenters and validators enabled', async () => {
	await fixture(async ({ dir }) => {
		prompts.inject(['Api', true, 'Api', true, true]);
		await createDatasource();
		await generateFeature({
			context: 'Files',
			aggregate: 'File',
			datasource: 'ApiDatasource',
			composition: true,
			boundary: 'Admin',
			scope: 'Library',
			validators: true,
			types: [],
			methods: [
				{ name: 'upload', httpMethod: 'post', route: '/upload', body: 'FormData', responseFormat: 'text' },
				{ name: 'download', httpMethod: 'get', route: '/files/{id}', responseFormat: 'blob' },
				{ name: 'bytes', httpMethod: 'get', route: '/files/{id}/bytes', responseFormat: 'arrayBuffer' }
			]
		});
		const presenter = await fs.readFile('src/app/Presentation/Admin/Scopes/Library/FilePresenter.ts', 'utf8');
		assert.match(presenter, /upload\(command: FormData\)\s*\{\s*return createAsyncAction/);
		assert.doesNotMatch(presenter, /FormDataValidator/);
		compile(dir);
	});
});

test('file plan rejects syntax errors or changed sources before updating other files', async () => {
	await fixture(async ({ write }) => {
		const { applyChanges } = await import('../dist/utils/fileChanges.js');
		await write('a.ts', 'export {};');
		await write('b.ts', 'export {};');
		const first = { file: 'a.ts', original: 'export {};', updated: 'export const a=1;' };
		await assert.rejects(applyChanges([first, { ...first, file: 'b.ts', updated: 'export const = ;' }]), /Invalid TypeScript/);
		await assert.rejects(applyChanges([first, { ...first, file: 'b.ts', original: 'changed' }]), /changed/);
		assert.equal(await fs.readFile('a.ts', 'utf8'), 'export {};');
	});
});

test('CLI presenter modes, shared scope, independent validator and incremental methods compile together', async () => {
	await fixture(async ({ dir, write }) => {
		const { execFileSync } = await import('node:child_process');
		const bin = fileURLToPath(new URL('../dist/index.js', import.meta.url));
		const run = (...args) =>
			execFileSync(process.execPath, [bin, 'generate', ...args], { encoding: 'utf8', stdio: 'pipe', timeout: 15000 });
		const root = 'src/app/Presentation/Admin/Scopes/Catalog/';
		const read = (file) => fs.readFile(root + file, 'utf8');
		const domain = ['--context', 'Shop', '--aggregate', 'Book'];
		const target = [...domain, '--scope', 'Catalog', '--boundary', 'Admin'];
		prompts.inject(['Api', false, true, 'BaseValidator', 'en', true]);
		await createDatasource();
		await createSchema();
		run('scope', 'Catalog', '--boundary', 'Admin');
		await write(root + 'index.ts', 'export const keep = 42;\n');
		run('feature', '--crud', ...target, '--auto-compose', '--datasource', 'ApiDatasource');
		const actions = await read('BookPresenter.ts');
		assert.match(actions, /return this.useCases.collection/);
		assert.match(actions, /createAsyncAction/);
		assert.doesNotMatch(actions, /createAsyncResource/);
		run('validator', 'CreateBookCommand', ...target);
		const file = 'Validators/CreateBookCommandValidator.ts';
		const custom = (await read(file)) + '\n// custom rules\n';
		await write(root + file, custom);
		run('presenter', 'Raw', ...target, '--mode', 'direct', '--validators');
		run('presenter', 'Wrapped', ...target, '--mode', 'default');
		assert.equal(await read(file), custom);
		const raw = await read('RawPresenter.ts');
		assert.doesNotMatch(raw, /createAsync/);
		assert.match(raw, /return this.useCases.create\(CreateBookCommandValidator.validateAndThrow/);
		const wrapped = await read('WrappedPresenter.ts');
		assert.match(wrapped, /createAsyncResource/);
		assert.match(wrapped, /createAsyncAction/);
		const index = await read('index.ts');
		assert.equal(index.match(/import \{ createProvider \}/g)?.length, 1);
		assert.equal(index.match(/import \{ ShopContext \}/g)?.length, 1);
		assert.match(index, /export const keep = 42/);
		assert.equal(index.match(/= createProvider\(/g)?.length, 3);
		await write(root + 'BookPresenter.ts', actions.replace('constructor(', 'custom() {return 1;}\n constructor('));
		for (const name of ['ping', 'health'])
			run('repository-method', name, ...domain, '--repository', 'Book', '--http', 'get', '--route', '/' + name, '--response', 'void');
		run('presenter-method', 'ping', ...target, '--mode', 'default');
		assert.doesNotMatch(await read('BookPresenter.ts'), /health\(/);
		run('presenter-method', ...target, '--all');
		const end = await read('BookPresenter.ts');
		assert.match(end, /custom\(\)/);
		assert.match(end, /createAsyncResource\(\(\) => this.useCases.ping/);
		assert.match(end, /return this.useCases.health/);
		run('presenter-method', ...target, '--all');
		assert.equal(await read('BookPresenter.ts'), end);
		assert.equal(await read('index.ts'), index);
		assert.throws(() => run('presenter', 'Bad', ...target, '--mode', 'bad'), /mode/);
		await assert.rejects(read('BadPresenter.ts'), { code: 'ENOENT' });
		compile(dir);
	});
});

test('scope conflicts and invalid modes stop a CRUD feature before writing domain files', async () => {
	await fixture(async ({ write }) => {
		prompts.inject(['Api', false, true]);
		await createDatasource();
		const options = {
			crud: true,
			context: 'Shop',
			aggregate: 'Book',
			datasource: 'ApiDatasource',
			boundary: 'Admin',
			scope: 'Catalog',
			composition: true
		};
		await assert.rejects(generateFeature({ ...options, mode: 'other' }), /mode/);
		const file = 'src/app/Presentation/Admin/Scopes/Catalog/index.ts';
		for (const code of ['export const useBookPresenter = () => null;', "import { createProvider } from 'my-project';"]) {
			await write(file, code);
			await assert.rejects(generateFeature(options), /already exists|conflict/);
			assert.equal(await fs.readFile(file, 'utf8'), code);
			await assert.rejects(fs.access('src/app/Contexts/Shop/Book'), { code: 'ENOENT' });
		}
	});
});

test('cancelling the last validator prompt leaves no presenter, index or validator', async () => {
	await fixture(async () => {
		prompts.inject(['Api', false, true]);
		await createDatasource();
		await generateFeature({
			crud: true,
			context: 'Shop',
			aggregate: 'Book',
			datasource: 'ApiDatasource',
			composition: true,
			presenter: false
		});
		const { default: presenter } = await import('../dist/generate/presenter/generatePresenter.js');
		prompts.inject([true, new Error('cancel')]);
		await presenter({
			contextName: 'Shop',
			aggregateName: 'Book',
			presenterName: 'Book',
			useCasesName: 'Book',
			mode: 'actions',
			scope: 'Catalog',
			boundary: 'Admin'
		});
		await assert.rejects(fs.access('src/app/Presentation/Admin/Scopes/Catalog'), { code: 'ENOENT' });
	});
});

test('validator-from-type supports renamed inline type imports and ignores commented imports', () =>
	fixture(async ({ dir, write }) => {
		const { default: generate } = await import('../dist/generate/validator/updateValidator.js');
		await write('azure-net.config.ts', "export default {appBoundaries:['Admin']};");
		await write('src/app/Contexts/Shop/Order/Domain/index.ts', 'export interface ICommand {name:string; count:number}');
		const file = 'src/app/Presentation/Admin/Scopes/Shop/Validators/OrderValidator.ts';
		await write(
			file,
			`import { Validator, rules as r, type ValidationRules } from '@azure-net/kit/validation';
// import type { Order } from './obsolete';
import { type ICommand as Order } from '#contexts/Shop/Order/Domain/index.js';
export class OrderValidator extends Validator<Order> {protected rules(): ValidationRules<Order> {return {name:[r.string(),r.notEmpty()]};}}`
		);
		const run = async () => {
			prompts.inject(['Admin', 'Shop', 'OrderValidator.ts']);
			await generate();
			return fs.readFile(file, 'utf8');
		};
		const result = await run();
		assert.match(result, /"count": \[r.number\(\)\]/);
		assert.match(result, /r.notEmpty\(\)/);
		assert.equal(await run(), result);
		compile(dir);
	}));
