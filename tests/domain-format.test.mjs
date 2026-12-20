import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import formatDomain from '../dist/format/formatDomain.js';
import generateIndexes from '../dist/generate/domain/generateDomainIndexes.js';

const domain = 'src/app/Contexts/Identity/User/Domain';
async function fixture(files, run) {
	const cwd = process.cwd();
	const root = await fs.mkdtemp(path.join(os.tmpdir(), 'domain-format-'));
	try {
		for (const [name, text] of Object.entries(files)) {
			const file = path.join(root, name);
			await fs.mkdir(path.dirname(file), { recursive: true });
			await fs.writeFile(file, text);
		}
		process.chdir(root);
		await run(async (name) => fs.readFile(path.join(root, name), 'utf8'));
	} finally {
		process.chdir(cwd);
		await fs.rm(root, { recursive: true, force: true });
	}
}

test('domain indexes recursively export local children in all contexts and preserve exports', async () => {
	await fixture(
		{
			[`${domain}/Resources/User.ts`]: 'export interface IUser {}',
			[`${domain}/index.ts`]: "export * from './Custom';\n",
			'src/app/Contexts/SharedKernel/Contracts/Identity/Member.ts': 'export interface IMember {}',
			'src/app/Contexts/Identity/User/Application/UseCases/User.ts': 'export class User {}'
		},
		async (read) => {
			await generateIndexes();
			assert.match(await read(`${domain}/index.ts`), /Custom/);
			assert.match(await read(`${domain}/index.ts`), /\.\/Resources/);
			assert.match(await read(`${domain}/Resources/index.ts`), /\.\/User/);
			assert.match(await read('src/app/Contexts/SharedKernel/Contracts/Identity/index.ts'), /\.\/Member/);
			await assert.rejects(read('src/app/Contexts/Identity/User/Application/index.ts'), /ENOENT/);
			const before = await read(`${domain}/index.ts`);
			await generateIndexes();
			assert.equal(await read(`${domain}/index.ts`), before);
		}
	);
});
test('renames symbols and references without renaming unrelated declarations or files', async () => {
	await fixture(
		{
			[`${domain}/User.ts`]: 'export interface User { status: Status }\nexport enum Status { Active }',
			'src/use.ts': `import { User, Status } from './app/Contexts/Identity/User/Domain/User';\nconst user: User = {status: Status.Active};`,
			'src/unrelated.ts': 'export interface User { value: string }'
		},
		async (read) => {
			await formatDomain({ context: 'Identity', yes: true });
			assert.match(await read(`${domain}/User.ts`), /interface IUser/);
			assert.match(await read(`${domain}/User.ts`), /enum StatusEnum/);
			assert.match(await read('src/use.ts'), /StatusEnum.Active/);
			assert.match(await read('src/use.ts'), /user: IUser/);
			assert.match(await read('src/unrelated.ts'), /interface User/);
		}
	);
});
test('format-types handles nested properties and missing generics, preserves builtins and imports', async () => {
	await fixture(
		{
			[`${domain}/User.ts`]: `import type { Imported } from './absent';
/** Keep documentation. */
export interface IUser<T> {
 name: (string | null);
 nested: { value: number | null };
 array: Array<string | null>;
 generic: T;
 date: Date;
 imported: Imported;
 missing: Missing<string> | null;
 other: Missing;
 nil: null;
}
export type Alias = string | null;
export class Model { value: string | null = null; }`
		},
		async (read) => {
			await formatDomain({ all: true, formatTypes: true, yes: true });
			const result = await read(`${domain}/User.ts`);
			assert.match(result, /name\?: string/);
			assert.match(result, /value\?: number/);
			assert.match(result, /Array<string \| null>/);
			assert.match(result, /missing\?: IMissing<string>/);
			assert.match(result, /interface IMissing<_T1 = unknown>/);
			assert.doesNotMatch(result, /interface (IDate|IImported|IT)\b/);
			assert.match(result, /nil: null/);
			assert.match(result, /type Alias = string \| null/);
			assert.equal(result.match(/Keep documentation/g).length, 1);
			await formatDomain({ all: true, formatTypes: true, yes: true });
			assert.equal(await read(`${domain}/User.ts`), result);
		}
	);
});
test('dry-run and name collisions never write partial changes', async () => {
	const source = 'export interface User {}\nexport interface IUser {}';
	await fixture({ [`${domain}/User.ts`]: source }, async (read) => {
		await assert.rejects(formatDomain({ all: true, yes: true }), /collision/);
		assert.equal(await read(`${domain}/User.ts`), source);
	});
	await fixture({ [`${domain}/User.ts`]: 'export interface User {}' }, async (read) => {
		await formatDomain({ all: true, dryRun: true });
		assert.equal(await read(`${domain}/User.ts`), 'export interface User {}');
	});
});
test('Svelte named imports preserve local names and markup', async () => {
	await fixture(
		{
			[`${domain}/User.ts`]: 'export enum Status { Active }',
			'src/View.svelte': `<script lang="ts">\nimport { Status } from './app/Contexts/Identity/User/Domain/User';\nconst active = Status.Active;\n</script>\n{Status.Active}`
		},
		async (read) => {
			await formatDomain({ all: true, yes: true });
			const text = await read('src/View.svelte');
			assert.match(text, /StatusEnum as Status/);
			assert.match(text, /\{Status.Active\}/);
			assert.match(text, /active = Status.Active/);
		}
	);
});
test('selection leaves other contexts alone, explicit aliases and reexports remain usable', async () => {
	await fixture(
		{
			[`${domain}/User.ts`]: 'export interface User {}',
			[`${domain}/index.ts`]: "export { User } from './User';",
			'src/use.ts': `import type { User as LocalUser } from './app/Contexts/Identity/User/Domain';\nexport const user: LocalUser = {};`,
			'src/app/Contexts/Billing/Wallet/Domain/Wallet.ts': 'export interface Wallet {}'
		},
		async (read) => {
			await formatDomain({ context: 'Identity', yes: true });
			assert.match(await read('src/use.ts'), /User as LocalUser/);
			assert.match(await read(`${domain}/index.ts`), /IUser/);
			assert.equal(await read('src/app/Contexts/Billing/Wallet/Domain/Wallet.ts'), 'export interface Wallet {}');
		}
	);
});
test('syntax errors stop the formatter without writing files', async () => {
	await fixture({ [`${domain}/User.ts`]: 'export interface User { value: ; }' }, async (read) => {
		await assert.rejects(formatDomain({ all: true, yes: true }), /invalid TypeScript/);
		assert.equal(await read(`${domain}/User.ts`), 'export interface User { value: ; }');
	});
});
test('missing types do not get invented without format-types', async () => {
	await fixture({ [`${domain}/User.ts`]: 'export interface IUser {value: Missing | null}' }, async (read) => {
		await formatDomain({ all: true, yes: true });
		assert.equal(await read(`${domain}/User.ts`), 'export interface IUser {value: Missing | null}');
	});
});
test('namespace imports used only by Svelte markup abort safely', async () => {
	await fixture(
		{
			[`${domain}/User.ts`]: 'export enum Status { Active }',
			'src/View.svelte': `<script lang="ts">import * as Model from './app/Contexts/Identity/User/Domain/User';</script>{Model.Status.Active}`
		},
		async (read) => {
			await assert.rejects(formatDomain({ all: true, yes: true }), /namespace reference/);
			assert.equal(await read(`${domain}/User.ts`), 'export enum Status { Active }');
		}
	);
});
test('importer name collisions abort without changing declarations', async () => {
	await fixture(
		{
			[`${domain}/User.ts`]: 'export interface User {}',
			'src/use.ts': `import { User } from './app/Contexts/Identity/User/Domain/User';\ninterface IUser { value: string }\nlet user: User;`
		},
		async (read) => {
			await assert.rejects(formatDomain({ all: true, yes: true }), /collision/);
			assert.equal(await read(`${domain}/User.ts`), 'export interface User {}');
		}
	);
});
