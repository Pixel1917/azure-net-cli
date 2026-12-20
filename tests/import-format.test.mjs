import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { formatImportText } from '../dist/format/formatImports.js';
import formatImports from '../dist/format/formatImports.js';
import { runCheck } from '../dist/checks/index.js';
const checkImports = () => runCheck('imports');

test('stable order: values, types, styles and side effects; mixed imports stay intact', () => {
	const source = `// file header\nimport './init';\nimport type { T } from 'types';\nimport styles from './x.module.scss';\nimport { b, type B } from 'b';\nimport { a } from 'a';\nimport { type C } from 'c';\nconst keep = import('dynamic');\nexport * from 'exports';`;
	const { content, warnings } = formatImportText(source, 'File.ts');
	assert.deepEqual(warnings, []);
	assert.ok(content.indexOf("from 'b'") < content.indexOf("from 'a'"));
	assert.ok(content.indexOf("from 'a'") < content.indexOf("from 'types'"));
	assert.ok(content.indexOf("from 'c'") < content.indexOf("import './init'"));
	assert.ok(content.indexOf("import './init'") < content.indexOf("from './x.module.scss'"));
	assert.ok(content.startsWith('// file header\n'));
	assert.ok(content.endsWith("const keep = import('dynamic');\nexport * from 'exports';"));
	assert.equal(formatImportText(content, 'File.ts').content, content);
});
test('attached comments and CRLF survive moves', () => {
	const source = "import type { T } from 't'; // type comment\r\n// value comment\r\nimport { v } from 'v';\r\nconst x = 1;";
	const { content } = formatImportText(source, 'File.ts');
	assert.ok(content.startsWith('// value comment\r\nimport { v }'));
	assert.match(content, /from 't'; \/\/ type comment\r\nconst/);
	assert.equal(content.replaceAll('\r\n', '').includes('\n'), false);
});
test('Svelte scripts sort independently without touching markup or CSS', () => {
	const source = `<script module lang="ts">\nimport './module.css';\nimport { a } from 'a';\n</script>\n<script lang="ts">\n import type { T } from 't';\n import { b } from 'b';\n</script>\n<div>import './fake'</div><style>div {color:red}</style>`;
	const { content } = formatImportText(source, 'View.svelte');
	const [module, instance] = content.split('</script>');
	assert.ok(module.indexOf("from 'a'") < module.indexOf("import './module.css'"));
	assert.ok(instance.indexOf("from 'b'") < instance.indexOf("from 't'"));
	assert.ok(content.endsWith("<div>import './fake'</div><style>div {color:red}</style>"));
	assert.equal(formatImportText(content, 'View.svelte').content, content);
});
test('does not move imports through executable code, directives or invalid syntax', () => {
	for (const source of [
		"import type { T } from 't';\nrun();\nimport { v } from 'v';",
		"// @ts-expect-error\nimport type { T } from 't';\nimport { v } from 'v';",
		"import { from 'broken';"
	]) {
		const result = formatImportText(source, 'File.ts');
		assert.equal(result.content, source);
		assert.ok(result.warnings.length);
	}
});
test('formats TSX, multiline imports and import attributes without changing bindings', () => {
	const input = `import './x.css';\nimport type { X } from 'types';\nimport {\n a as alias,\n type T\n} from 'values';\nimport data from './data.json' with { type: 'json' };\nconst element = <div>{alias}</div>;`;
	const result = formatImportText(input, 'File.tsx');
	assert.deepEqual(result.warnings, []);
	assert.match(result.content, /a as alias,\n type T/);
	assert.match(result.content, /with \{ type: 'json' \}/);
	assert.ok(result.content.endsWith('const element = <div>{alias}</div>;'));
});
test('CLI dry run does not write; checker accepts independently ordered Svelte scripts', async () => {
	const previous = process.cwd(),
		exit = process.exitCode,
		root = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-imports-'));
	try {
		process.chdir(root);
		await fs.mkdir('src');
		const source = `<script module>\nimport './module.css';\nimport { a } from 'a';\n</script><script>\nimport type { T } from 't';\nimport { b } from 'b';\n</script>`;
		await fs.writeFile('src/View.svelte', source);
		await formatImports({ dryRun: true });
		assert.equal(await fs.readFile('src/View.svelte', 'utf8'), source);
		await formatImports();
		assert.notEqual(await fs.readFile('src/View.svelte', 'utf8'), source);
		process.exitCode = 0;
		await checkImports();
		assert.equal(process.exitCode, 0);
	} finally {
		process.chdir(previous);
		process.exitCode = exit;
		await fs.rm(root, { recursive: true, force: true });
	}
});
