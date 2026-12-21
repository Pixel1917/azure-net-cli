import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('npm archive includes every compiled command but no source or local config', (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'azure-net-pack-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const output = execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--offline', '--pack-destination', dir, '--cache', dir], {
		cwd: new URL('../', import.meta.url),
		encoding: 'utf8'
	});
	const [archive] = JSON.parse(output);
	const files = archive.files.map((file) => file.path);
	const compiled = readdirSync(new URL('../dist/', import.meta.url), { recursive: true })
		.filter((file) => file.endsWith('.js'))
		.map((file) => 'dist/' + file.replaceAll('\\', '/'));
	assert.deepEqual(
		files.sort(),
		[
			'README.md',
			'package.json',
			'dist/ai/Manage.d.ts','dist/eslint/index.d.ts',
			'dist/openapi/index.d.ts',
			'dist/config/index.d.ts',
			'dist/config/types.d.ts',
			'dist/install/installFresh.d.ts',
			...compiled
		].sort()
	);
	assert.ok(files.includes('dist/index.js'));
});
