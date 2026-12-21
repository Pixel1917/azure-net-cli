import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from '../dist/smart/Inspect.js';
import { bindings } from '../dist/smart/Repository.js';
import { Linter } from 'eslint';
import ts from 'typescript-eslint';
import azure from '@azure-net/cli/eslint';

const contract = (context, aggregate, entity) => [
	'src/app/Contexts/' + context + '/' + aggregate + '/Domain/Ports/' + entity + 'Repository.ts',
	'export interface I' + entity + 'Repository {list():Promise<string[]>}'
];
test('inspect isolates a 250-aggregate project with repeated names', () => {
	const entries = Array.from({ length: 250 }, (_, i) => contract('Context' + (i % 10), 'Item' + i, 'Item'));
	const files = new Map(entries);
	const result = inspect(files, {});
	assert.equal(result.repositories.length, 250);
	assert.deepEqual(result, inspect(new Map(entries.reverse()), {}));
	const selected = inspect(files, { context: 'Context3', aggregate: 'Item53', repository: 'IItemRepository' });
	assert.equal(selected.repositories.length, 1);
	assert.deepEqual(selected.repositories[0].missingMethods, ['list']);
});
test('HTTP mappings cannot contain duplicates or anonymous methods', () => {
	for (const data of [[{ name: 'a' }, { name: 'a' }], [null], {}, [{ route: '/' }]]) assert.throws(() => bindings(JSON.stringify(data)));
});
test('ESLint never reuses a stale buffer for a different version of the same file', () => {
	const linter = new Linter();
	const options = { filename: 'src/app/ApplicationCore/Api.ts' };
	const config = [{ files: ['**/*.ts'], languageOptions: { parser: ts.parser } }, ...azure.configs.recommended];
	for (let i = 0; i < 60; i++) {
		const code = i % 2 ? "import type {Something} from '#presentation/Public/Example';" : "import type {Something} from './Example';";
		assert.deepEqual(
			linter.verify(code, config, options).map((m) => m.ruleId),
			i % 2 ? ['azure-net/no-invalid-dependencies'] : []
		);
	}
});
test('strict import spacing fix preserves comments and side effects', () => {
	const linter = new Linter();
	const options = { filename: 'src/routes/Module.ts' };
	const config = [{ files: ['**/*.ts'], languageOptions: { parser: ts.parser } }, ...azure.configs.strict];
	const source = "import './first';\nimport './second';\n// preserve\nexport const mode = 1;";
	assert.equal(linter.verifyAndFix(source, config, options).output, source);
});
