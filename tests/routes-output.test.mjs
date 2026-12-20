import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import ts from 'typescript';
import generate from '../dist/generate/routes/generateRoutes.js';

const fixture = async (run) => {
	const cwd = process.cwd();
	const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-router-'));
	process.chdir(root);
	const page = async (name, filename = '+page.svelte') => {
		await fs.mkdir(`src/routes/${name}`, { recursive: true });
		await fs.writeFile(`src/routes/${name}/${filename}`, '');
	};
	try {
		await run(page);
	} finally {
		process.chdir(cwd);
		await fs.rm(root, { recursive: true, force: true });
	}
};
const read = (file) => fs.readFile(`src/bootstrap/Routes/${file}`, 'utf8');
const syntax = (source) => assert.equal(ts.createSourceFile('Routes.ts', source, ts.ScriptTarget.Latest, true).parseDiagnostics.length, 0);

test('creates only root SvelteKit groups with shared typed context and native route IDs', () =>
	fixture(async (page) => {
		await page('');
		await page('(public)/catalog/(members)/[[lang]]/[id=integer]');
		await page('(public)/files/[...path]');
		await page('api', '+server.ts');
		await page('load', '+page.ts');
		await generate();
		assert.match(await read('Router.ts'), /new Router\(\[routes\], \{ provide, unknownRoutes: 'deny' \}\)/);
		const global = await read('Routes.ts');
		assert.match(global, /page\('\/'/);
		assert.doesNotMatch(global, /api|load/);
		await assert.rejects(read('Public/Catalog/Members/Routes.ts'), /ENOENT/);
		assert.match(await read('Context.ts'), /Router\.withContext<ReturnType<typeof provide>>\(\)/);
		assert.match(await read('Public/Routes.ts'), /from '\.\.\/Context'/);
		const member = await read('Public/Routes.ts');
		assert.match(member, /page\('\/catalog\/\[\[lang\]\]\/\[id=integer\]'/);
		assert.match(member, /routeId: '\/\(public\)\/catalog\/\(members\)\/\[\[lang\]\]\/\[id=integer\]'/);
		syntax(member);
		syntax(global);
	}));

test('reruns preserve edits byte-for-byte, append only new entries, and keep trailing comments/commas', () =>
	fixture(async (page) => {
		await page('(public)/old');
		await generate();
		const file = 'src/bootstrap/Routes/Public/Routes.ts';
		let content = await read('Public/Routes.ts');
		content = content
			.replace('pages: [', 'access: () => true,\n pages: [')
			.replace('routeId:', 'title: "Custom", access: () => false, routeId:');
		content = content.replace(/\n\t\]/, ', // preserved trailing comment\n\t]');
		await fs.writeFile(file, content);
		const router = '// hand maintained\n' + (await read('Router.ts'));
		await fs.writeFile('src/bootstrap/Routes/Router.ts', router);
		await generate();
		assert.equal(await read('Public/Routes.ts'), content);
		await page('(public)/new');
		await page('(admin)/dashboard');
		await generate();
		const next = await read('Public/Routes.ts');
		assert.match(next, /Custom/);
		assert.match(next, /preserved trailing comment/);
		assert.match(next, /page\('\/new'/);
		assert.equal((next.match(/page\('\/old'/g) ?? []).length, 1);
		assert.equal(await read('Router.ts'), router);
		syntax(next);
		syntax(await read('Routes.ts'));
		await generate();
		assert.equal(await read('Public/Routes.ts'), next);
	}));

test('unsupported edits fail before any file is written; legacy index is never overwritten', () =>
	fixture(async (page) => {
		await page('(public)/old');
		await fs.mkdir('src/bootstrap/Routes', { recursive: true });
		await fs.writeFile('src/bootstrap/Routes/index.ts', '// legacy exports');
		await generate();
		assert.equal(await read('index.ts'), '// legacy exports');
		const original = await read('Routes.ts');
		await fs.writeFile('src/bootstrap/Routes/Public/Routes.ts', 'export const routes = buildRoutes();');
		await page('(admin)/new');
		await assert.rejects(generate(), /Cannot safely update/);
		assert.equal(await read('Routes.ts'), original);
		await assert.rejects(read('Admin/Routes.ts'), /ENOENT/);
	}));

test('duplicate paths and output-name collisions fail without writing', () =>
	fixture(async (page) => {
		await page('(a)/same');
		await page('(b)/same');
		await assert.rejects(generate(), /Duplicate public/);
		await assert.rejects(read('Router.ts'), /ENOENT/);
	}));

test('only root parentheses define folders; generated imports and literals use project conventions', () =>
	fixture(async (page) => {
		await page('(public)/(nested)/catalog/deep/[id]');
		await page('plain/(nested)/more');
		await page('(account)/settings/(private)/profile');
		await page("(public)/author's-book");
		await generate();
		const files = [];
		const walk = async (dir) => {
			for (const item of await fs.readdir(dir, { withFileTypes: true })) {
				const file = path.join(dir, item.name);
				if (item.isDirectory()) await walk(file);
				else files.push(file);
			}
		};
		await walk('src/bootstrap/Routes');
		assert.deepEqual(files.map((f) => path.relative('src/bootstrap/Routes', f)).sort(), [
			'Account/Routes.ts',
			'Context.ts',
			'Public/Routes.ts',
			'Router.ts',
			'Routes.ts',
			'index.ts'
		]);
		assert.match(await read('Routes.ts'), /page\('\/plain\/more'/);
		assert.match(await read('Public/Routes.ts'), /page\('\/catalog\/deep\/\[id\]'/);
		assert.match(await read('Account/Routes.ts'), /page\('\/settings\/profile'/);
		for (const file of files) {
			const content = await fs.readFile(file, 'utf8');
			syntax(content);
			const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
			const visit = (node) => {
				if (ts.isStringLiteral(node)) assert.equal(node.getText(source)[0], "'", content);
				if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
					assert.doesNotMatch(node.moduleSpecifier.text, /\.js$/);
				ts.forEachChild(node, visit);
			};
			visit(source);
		}
	}));

test('preserves shared context and honors aliased page imports when appending', () =>
	fixture(async (page) => {
		await page('(public)/first');
		await generate();
		const context = (await read('Context.ts')).replace('() => ({})', '() => ({ authenticated: true })');
		await fs.writeFile('src/bootstrap/Routes/Context.ts', context);
		let routes = (await read('Public/Routes.ts'))
			.replace('{ page, group }', '{ page as routePage, group }')
			.replace(/page\(/g, 'routePage(');
		await fs.writeFile('src/bootstrap/Routes/Public/Routes.ts', routes);
		await page('(public)/(nested)/second');
		await generate();
		assert.equal(await read('Context.ts'), context);
		routes = await read('Public/Routes.ts');
		assert.equal((routes.match(/routePage\('\/first'/g) ?? []).length, 1);
		assert.match(routes, /routePage\('\/second'/);
		await generate();
		assert.equal(await read('Public/Routes.ts'), routes);
	}));

test('does not duplicate or remove pages in existing nested generated groups', () =>
	fixture(async (page) => {
		await page('(public)/catalog/(members)/old');
		await fs.mkdir('src/bootstrap/Routes/Public/Catalog/Members', { recursive: true });
		const root =
			"import { group } from '@azure-net/kit';\nimport { routes as PublicRoutes } from './Public/Routes.js';\nexport const routes = group('/', { pages: [PublicRoutes] });\n";
		const parent =
			"import { group } from '@azure-net/kit';\nimport { routes as MembersRoutes } from './Catalog/Members/Routes.js';\nexport const routes = group('/', { pages: [MembersRoutes] });\n";
		const child =
			"import { page, group } from '@azure-net/kit';\nexport const routes = group('/catalog', { access: () => false, pages: [page('/catalog/old')] });\n";
		await fs.writeFile('src/bootstrap/Routes/Routes.ts', root);
		await fs.writeFile('src/bootstrap/Routes/Public/Routes.ts', parent);
		await fs.writeFile('src/bootstrap/Routes/Public/Catalog/Members/Routes.ts', child);
		await generate();
		assert.equal(await read('Public/Routes.ts'), parent);
		assert.equal(await read('Public/Catalog/Members/Routes.ts'), child);
		await page('(public)/new');
		await generate();
		assert.match(await read('Public/Routes.ts'), /from '\.\.\/Context'/);
		assert.doesNotMatch(await read('Public/Routes.ts'), /page\('\/catalog\/old'/);
		assert.equal(await read('Public/Catalog/Members/Routes.ts'), child);
	}));

test('groups without pages produce no files, resets with dotted group names are pages', () =>
	fixture(async (page) => {
		await page('(api)/v1', '+server.ts');
		await page('(load)/feed', '+page.ts');
		await page('(docs.v2)/start', '+page@(docs.v2).svelte');
		await generate();
		assert.match(await read('DocsV2/Routes.ts'), /page\('\/start'/);
		assert.doesNotMatch(await read('Routes.ts'), /ApiRoutes|LoadRoutes/);
		await assert.rejects(read('Api/Routes.ts'), { code: 'ENOENT' });
	}));

test('local page identifier does not shadow a newly imported typed page factory', () =>
	fixture(async (page) => {
		await page('(public)/home');
		await generate();
		const file = 'src/bootstrap/Routes/Routes.ts';
		const existing = "const page = (value:string) => value;\nconst first=page('/settings');\n" + (await read('Routes.ts'));
		await fs.writeFile(file, existing);
		await page('settings');
		await generate();
		const output = await read('Routes.ts');
		assert.match(output, /import \{ page as routePage2 \}/);
		assert.match(output, /routePage2\('\/settings'/);
		await generate();
		assert.equal(await read('Routes.ts'), output);
	}));

test('duplicate layout resets and colliding root group names fail before any writes', () =>
	fixture(async (page) => {
		await page('(user-area)/a');
		await page('(user-area)/a', '+page@.svelte');
		await assert.rejects(generate(), /Duplicate public/);
		await fs.unlink('src/routes/(user-area)/a/+page@.svelte');
		await page('(user_area)/b');
		await assert.rejects(generate(), /collision/);
		await assert.rejects(read('Routes.ts'), { code: 'ENOENT' });
	}));

test('moving an existing page between groups stops without silently changing guard ownership', () =>
	fixture(async (page) => {
		await page('(public)/profile');
		await generate();
		const before = await read('Public/Routes.ts');
		await fs.rename('src/routes/(public)', 'src/routes/(account)');
		await assert.rejects(generate(), /changed routeId/);
		assert.equal(await read('Public/Routes.ts'), before);
		await assert.rejects(read('Account/Routes.ts'), { code: 'ENOENT' });
	}));
