import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Linter } from 'eslint';
import ts from 'typescript-eslint';
import azure from '@azure-net/cli/eslint';

const fixture = (t) => {
	const cwd = fs.mkdtempSync(join(tmpdir(), 'azure-code-'));
	t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
	const write = (file, value) => {
		fs.mkdirSync(join(cwd, file, '..'), { recursive: true });
		fs.writeFileSync(join(cwd, file), value);
	};
	const read = (file) => fs.readFileSync(join(cwd, file), 'utf8');
	const run = (expected, ...args) => {
		const r = spawnSync(process.execPath, [resolve('dist/index.js'), ...args, '--json'], { cwd, encoding: 'utf8', timeout: 20000 });
		assert.equal(r.status, expected, r.stdout + r.stderr);
		return JSON.parse(r.stdout);
	};
	write('package.json', '{"type":"module"}');
	return { write, read, run, cwd };
};
test('ESLint: buffers, custom project alias, scope rules and safe fix', (t) => {
	const { cwd, write } = fixture(t);
	write('tsconfig.json', JSON.stringify({ compilerOptions: { paths: { '@ui/*': ['./src/app/Presentation/*'] } } }));
	const lint = new Linter({ cwd });
	const configs = [{ files: ['**/*.ts'], languageOptions: { parser: ts.parser } }, ...azure.configs.strict];
	const filename = join(cwd, 'src/app/ApplicationCore/Api.ts');
	const code = "import { useStore } from '@ui/Store';\r\nfunction example() {}";
	const result = lint.verifyAndFix(code, configs, { filename });
	assert.equal(result.output, code.replace('\r\n', '\r\n\r\n'));
	assert.deepEqual(
		result.messages.map((m) => m.ruleId),
		['azure-net/no-invalid-dependencies', 'azure-net/no-function-declaration']
	);
	const messages = lint.verify('const foo=()=>1;', configs, { filename: join(cwd, 'src/app/Presentation/Admin/Scopes/User/Helpers.ts') });
	assert.deepEqual(messages.map((m) => m.ruleId).sort(), ['azure-net/no-standalone-functions', 'azure-net/scope-root']);
	assert.deepEqual(
		lint.verify('const callbacks={foo:()=>1};', configs, { filename: join(cwd, 'src/app/Contexts/Shop/Item/Domain/Types.ts') }),
		[]
	);
});
test('ESLint install previews and reruns safely', (t) => {
	const { run, read } = fixture(t);
	assert.equal(run(0, 'add', 'eslint', '--dry-run').files.length, 2);
	assert.equal(run(0, 'add', 'eslint').files.length, 2);
	assert.deepEqual(run(0, 'add', 'eslint').files, []);
	run(0, 'add', 'eslint', '--strict');
	assert.match(read('eslint.config.mjs'), /azureNet.configs.strict/);
});
const base = 'src/app/Contexts/Shop/Item/';
const port = base + 'Domain/Ports/ItemRepository.ts';
const repo = base + 'Infrastructure/Repositories/ItemRepository.ts';
const scope = ['--boundary', 'Admin', '--scope', 'Shop'];
test('workflow: domain, repository, composition, presenter, validator, incremental edits', (t) => {
	const { run, write, read, cwd } = fixture(t);
	write('src/app/ApplicationCore/Http/ApiDatasource/Datasource.ts', 'export interface IApiDatasource {} export class ApiDatasource {}');
	write(
		'src/app/ApplicationCore/Http/ApiDatasource/HttpProvider.ts',
		'export const HttpProvider = new CompositionRoot({ register: () => ({ApiDatasource: () => new ApiDatasource()}) });'
	);
	write('src/app/ApplicationCore/Validation/BaseValidator.ts', 'export abstract class BaseValidator<T> {}');
	const dto = base + 'Domain/DTO/Commands/CreateItemCommand.ts';
	write(dto, 'export interface ICreateItemCommand {name:string;}');
	write(
		port,
		"import type {ICreateItemCommand} from '../DTO/Commands/CreateItemCommand';\nexport interface IItemRepository {create(command:ICreateItemCommand):Promise<string>;}"
	);
	assert.deepEqual(run(0, 'inspect').repositories[0].missingMethods, ['create']);
	assert.match(run(1, 'sync', '--yes').error, /methods/);
	const args = [
		'generate',
		'from-port',
		'Item',
		...scope,
		'--validators',
		'--methods',
		JSON.stringify([{ name: 'create', httpMethod: 'post', route: '/items' }])
	];
	assert.ok(run(0, ...args, '--dry-run').changes.length >= 5);
	assert.equal(fs.existsSync(join(cwd, repo)), false);
	run(0, ...args, '--yes');
	const initial = read(repo);
	assert.match(initial, /http.post/);
	assert.deepEqual(run(0, 'sync', ...scope, '--yes').changes, []);
	const ui = 'src/app/Presentation/Admin/Scopes/Shop/';
	const val = ui + 'Validators/CreateItemCommandValidator.ts';
	const before = read(val);
	write(dto, 'export interface ICreateItemCommand {name:string; age:number;}');
	const cmd = ['sync', 'validator', '--context', 'Shop', '--aggregate', 'Item', ...scope, '--yes'];
	run(0, ...cmd);
	assert.match(read(val), /age/);
	assert.ok(before.includes('name'));
	assert.deepEqual(run(0, ...cmd).changes, []);
	const contract = read(port).replace('Promise<string>;', 'Promise<string>; find(id:number):Promise<string>;');
	write(port, contract);
	const inventory = run(0, 'inspect', '--repository', 'IItemRepository').repositories[0];
	assert.deepEqual(inventory.presenters[0].missingMethods, ['find']);
	write(repo, initial.replace('async create', '/* custom */ async create'));
	const mapping = JSON.stringify([{ name: 'find', httpMethod: 'get', route: '/items/{id}' }]);
	run(0, 'sync', ...scope, '--methods', mapping, '--yes');
	assert.match(read(repo), /custom/);
	assert.match(read(repo), /encodeURIComponent\(id\)/);
	assert.match(read(ui + 'ItemPresenter.ts'), /find\(/);
	assert.equal(read(port), contract);
	assert.deepEqual(run(0, 'sync', ...scope, '--yes').changes, []);
	write(port, contract.replace('id:number', 'id:string'));
	assert.match(run(1, 'sync', '--yes').error, /signature/);
});
test('reverse migration requires explicit opt-in and never replaces an existing port', (t) => {
	const { write, run, read } = fixture(t);
	write(repo, 'export class ItemRepository {private hidden(){} async list():Promise<string[]>{return []}}');
	assert.match(run(1, 'sync', '--yes').error, /Missing port/);
	run(0, 'generate', 'port', 'Item', '--yes');
	const text = read(port);
	assert.match(text, /list\(\): Promise<string\[\]>/);
	assert.doesNotMatch(text, /hidden/);
	run(1, 'generate', 'port', 'Item', '--yes');
	assert.equal(read(port), text);
});

test('a late composition failure leaves even the first layer untouched', (t) => {
	const { write, cwd, run, read } = fixture(t);
	const original = 'export interface IItemRepository { find(id: string): Promise<string> }';
	write(port, original);
	write('src/app/ApplicationCore/Http/ApiDatasource/Datasource.ts', 'export interface IApiDatasource {} export class ApiDatasource {}');
	const args = [
		'generate',
		'from-port',
		'IItemRepository',
		'--datasource',
		'Api',
		'--methods',
		JSON.stringify([{ name: 'find', httpMethod: 'get', route: '/items/{id}' }]),
		'--yes'
	];
	assert.match(run(1, ...args).error, /provider/i);
	assert.equal(read(port), original);
	for (const file of [repo, base + 'Domain/index.ts', base + 'Application/UseCases/ItemUseCases.ts'])
		assert.equal(fs.existsSync(join(cwd, file)), false);
});
test('unsafe migrations and ambiguous implementations require a decision', (t) => {
	const { run, write, cwd } = fixture(t);
	write(repo, 'export class ItemRepository {async find(){return "item"}}');
	assert.match(run(1, 'generate', 'port', '--yes').error, /explicit/);
	write(repo, 'export class ItemRepository {async find():Promise<InternalResponse>{throw 1}}');
	assert.match(run(1, 'generate', 'port', '--yes').error, /InternalResponse/);
	assert.equal(fs.existsSync(join(cwd, port)), false);
	write(port, 'export interface IItemRepository {find(id:string):Promise<number>;find(id:number):Promise<number>}');
	assert.match(run(1, 'sync', 'repository', '--yes').error, /overloads/);
});
test('non-interactive runs only preview, linked paths are refused', (t) => {
	const { run, write, cwd } = fixture(t);
	write(port, 'export interface IItemRepository {}');
	const preview = run(0, 'sync', 'use-cases');
	assert.equal(preview.applied, false);
	assert.equal(preview.changes.length, 1);
	assert.deepEqual(run(0, 'sync', 'use-cases', '--yes', '--dry-run'), preview);
	fs.symlinkSync(join(cwd, port), join(cwd, base, 'Alias.ts'));
	assert.match(run(1, 'sync', 'use-cases', '--yes').error, /linked/);
});
test('flat config integration preserves unrelated options and refuses dynamic configs', (t) => {
	const { cwd, write, read, run } = fixture(t);
	const code = "import { defineConfig } from 'eslint/config';\nexport default defineConfig([{rules:{eqeqeq:'error'}}]);";
	write('eslint.config.js', code);
	run(0, 'add', 'eslint');
	assert.match(read('eslint.config.js'), /eqeqeq:'error'/);
	assert.deepEqual(run(0, 'add', 'eslint').files, []);
	const dynamic = 'export default buildConfig();';
	write('eslint.config.js', dynamic);
	const result = spawnSync(process.execPath, [resolve('dist/index.js'), 'add', 'eslint'], { cwd, encoding: 'utf8' });
	assert.equal(result.status, 1);
	assert.equal(read('eslint.config.js'), dynamic);
});

test('ESLint invalidates aliases inherited through multiple configs', (t) => {
	const { cwd, write } = fixture(t);
	write('tsconfig.json', '{"extends":"./shared.json"}');
	write('shared.json', '{"extends":"./base.json"}');
	const lint = new Linter({ cwd });
	const configs = [{ files: ['**/*.ts'], languageOptions: { parser: ts.parser } }, ...azure.configs.recommended];
	const filename = join(cwd, 'src/app/ApplicationCore/Api.ts');
	for (const layer of ['ApplicationCore', 'Presentation/Admin', 'ApplicationCore']) {
		write('base.json', JSON.stringify({ compilerOptions: { paths: { '@local/*': ['./src/app/' + layer + '/*'] } } }));
		assert.deepEqual(
			lint.verify("import { A } from '@local/Store';", configs, { filename }).map((m) => m.ruleId),
			layer === 'ApplicationCore' ? [] : ['azure-net/no-invalid-dependencies']
		);
	}
});
test('sync repairs missing domain exports and imports rules only once fields exist', (t) => {
	const { run, write, read } = fixture(t);
	write('src/app/ApplicationCore/Validation/BaseValidator.ts', 'export abstract class BaseValidator<T> {}');
	write(port, 'export interface IItemRepository { find():Promise<string> }');
	const root = base + 'Domain/';
	write(root + 'index.ts', "export * from './DTO';\nexport const manual = true;\n");
	const dto = root + 'DTO/Commands/CreateItemCommand.ts';
	write(dto, 'export interface ICreateItemCommand {}');
	assert.ok(run(0, 'inspect').repositories[0].missingExports.includes('ICreateItemCommand'));
	const args = ['sync', 'validator', '--context', 'Shop', '--aggregate', 'Item', ...scope, '--yes'];
	run(0, ...args);
	const val = 'src/app/Presentation/Admin/Scopes/Shop/Validators/CreateItemCommandValidator.ts';
	assert.doesNotMatch(read(val), /rules as r/);
	write(dto, 'export interface ICreateItemCommand { name:string }');
	write(root + 'DTO/Commands/UpdateItemCommand.ts', 'export interface IUpdateItemCommand { id:string }');
	run(0, ...args);
	assert.match(read(root + 'index.ts'), /manual = true/);
	assert.match(read(val), /rules as r/);
	assert.deepEqual(run(0, 'inspect').repositories[0].missingExports, []);
	assert.deepEqual(run(0, ...args).changes, []);
	write(root + 'index.ts', "export type {ICreateItemCommand} from './DTO';");
	assert.match(run(1, ...args).error, /IUpdateItemCommand/);
});
