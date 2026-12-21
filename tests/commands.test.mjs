import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createProgram } from '../dist/commands/program.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const binary = fileURLToPath(new URL('../' + pkg.bin['azure-net'], import.meta.url));

test('executable reports the version of its package', () => {
	const result = run('--version');
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout.trim(), pkg.version);
});

test('commands are registered once per program without sharing options', () => {
	const first = createProgram('1');
	const second = createProgram('2');
	const inspect = (command) => {
		const names = command.commands.map((item) => item.name());
		assert.equal(new Set(names).size, names.length, command.name());
		for (const item of command.commands) inspect(item);
	};
	inspect(first);
	assert.equal(first.version(), '1');
	assert.equal(second.version(), '2');
	assert.notEqual(first.commands[0], second.commands[0]);
});

test('conflicting feature options fail before prompting or writing', () => {
	const result = run('generate', 'feature', '--auto-compose', '--no-composition');
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Choose either/);
});
test('check exposes function and scope structure checks', () => {
	const result = run('check', '--help');
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /functions/);
	assert.match(result.stdout, /presentation/);
});
function run(...args) {
	return spawnSync(process.execPath, [binary, ...args], { encoding: 'utf8' });
}
test('published CLI exposes new commands and removes legacy command groups', () => {
	const help = run('--help');
	assert.equal(help.status, 0, help.stderr);
	for (const name of ['prettier-config', 'folders-update', 'core', 'bootstrap', 'git-hooks']) assert.ok(help.stdout.includes(name));
	assert.match(run('add', '--help').stdout, /ai/);
	for (const name of ['init', 'create', 'foundation']) {
		const result = run(name);
		assert.notEqual(result.status, 0);
		assert.match(result.stderr, /unknown command/);
	}
});
test('fast commands expose spec and composition controls without prompting', () => {
	const result = run('generate', 'feature', '--help');
	assert.equal(result.status, 0, result.stderr);
	for (const flag of ['--crud', '--spec', '--context', '--aggregate', '--auto-compose', '--no-composition', '--no-presenter'])
		assert.ok(result.stdout.includes(flag));
	for (const name of ['feature-preset', 'aggregate-preset']) assert.notEqual(run('generate', name).status, 0);
});
test('domain maintenance commands expose preview and explicit scope controls', () => {
	const indexes = run('generate', 'domain-indexes', '--help');
	assert.equal(indexes.status, 0, indexes.stderr);
	const format = run('format', 'domain', '--help');
	assert.equal(format.status, 0, format.stderr);
	for (const flag of ['--context', '--all', '--format-types', '--dry-run', '--yes']) assert.ok(format.stdout.includes(flag));
});

test('format imports exposes a read-only preview', () => {
	const result = run('format', 'imports', '--help');
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /--dry-run/);
});
