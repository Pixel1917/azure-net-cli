import path from 'node:path';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import prompts from 'prompts';
import { resolveConfig } from '../config/resolveConfig.js';
import { safePath, sources } from '../utils/projectSources.js';
import { applyChanges, parseSource, type FileChange } from '../utils/fileChanges.js';
import { inspect, type Options, type Row } from './Inspect.js';
import { HTTP_METHODS, type MethodInput } from '../generate/repository/RepositoryMethods.js';
import { bindings } from './Repository.js';
import { sync } from './Sync.js';

const askMappings = async (row: Row, opts: Options) => {
	const items = bindings(opts.methods);
	for (const name of row.missingMethods) {
		if (items.some((item) => item.name === name)) continue;
		const choice = await prompts([
			{
				type: 'select',
				name: 'httpMethod',
				message: row.name + '.' + name,
				choices: HTTP_METHODS.map((value) => ({ title: value.toUpperCase(), value }))
			},
			{
				type: 'text',
				name: 'route',
				message: 'HTTP path (e.g. /api/items/{id})',
				validate: (v: string) => v.startsWith('/') || 'Expected an absolute path'
			}
		]);
		if (!choice.route) return false;
		items.push({ name, httpMethod: choice.httpMethod, route: choice.route } as MethodInput);
	}
	if (items.length) opts.methods = JSON.stringify(items);
	return true;
};
const plan = async (files: Map<string, string>, part: string, rows: Row[], opts: Options) => {
	const cfg = await resolveConfig();
	const root = process.cwd();
	const temp = await fs.mkdtemp(path.join(tmpdir(), 'azure-sync-'));
	const log = console.log;
	try {
		await fs.mkdir(path.join(temp, 'src/app'), { recursive: true });
		for (const [file, text] of files) {
			const dest = path.join(temp, file);
			await fs.mkdir(path.dirname(dest), { recursive: true });
			await fs.writeFile(dest, text);
		}
		await fs.writeFile(path.join(temp, 'azure-net.config.js'), 'export default ' + JSON.stringify(cfg));
		process.chdir(temp);
		console.log = () => {};
		await sync(part, rows, opts);
		const output = await sources('src/app');
		process.chdir(root);
		const changes: FileChange[] = [];
		for (const [file, updated] of output) {
			const original = files.get(file) ?? null;
			if (original === updated) continue;
			parseSource(file, updated);
			changes.push({ file: await safePath(file), original, updated });
		}
		return changes.sort((a, b) => a.file.localeCompare(b.file));
	} finally {
		console.log = log;
		process.chdir(root);
		await fs.rm(temp, { recursive: true, force: true });
	}
};
export const run = async (part: string, opts: Options) => {
	try {
		for (const key of ['context', 'aggregate', 'repository', 'boundary', 'scope', 'presenter', 'command'] as const)
			if (opts[key] !== undefined && !/^[A-Z][A-Za-z0-9]*$/.test(opts[key])) throw Error('Expected PascalCase for ' + key);
		const files = await sources('src/app');
		const info = inspect(files, opts);
		if (part === 'inspect') {
			if (opts.json) console.log(JSON.stringify(info));
			else {
				for (const r of info.repositories) {
					console.log([r.context, r.aggregate, r.name].join('/') + ' (' + r.methods.length + ' methods)');
					for (const item of r.presenters)
						if (item.missingMethods.length) console.log('  ' + item.file + ': ' + item.missingMethods.join(', '));
					for (const [label, list] of Object.entries({
						missing: r.missing,
						exports: r.missingExports,
						implement: r.missingMethods,
						extra: r.extraMethods,
						conflicts: r.conflicts
					}))
						if (list.length) console.log('  ' + label + ': ' + list.join(', '));
				}
				console.log(
					info.commands.length + ' commands, ' + info.presenters.length + ' presenters, ' + info.validators.length + ' validators'
				);
			}
			return;
		}
		if (
			!opts.json &&
			!opts.yes &&
			process.stdin.isTTY &&
			['all', 'repository', 'from-port'].includes(part) &&
			info.repositories.length === 1
		) {
			const row = info.repositories[0]!;
			if (!row.conflicts.length && !(await askMappings(row, opts))) return;
		}
		const changes = await plan(files, part, info.repositories, opts);
		const summary = changes.map((c) => ({ file: c.file, action: c.original === null ? 'create' : 'update' }));
		if (!opts.json) console.log(summary.map((c) => c.action + ' ' + c.file).join('\n') || 'Already synchronized.');
		const approved =
			!opts.dryRun &&
			changes.length > 0 &&
			(opts.yes ||
				(!opts.json &&
					process.stdin.isTTY &&
					(await prompts({ type: 'confirm', name: 'ok', message: 'Apply these changes?', initial: false })).ok));
		if (approved) {
			const latest = await sources('src/app');
			if (latest.size !== files.size || [...files].some(([file, text]) => latest.get(file) !== text))
				throw Error('Project changed during preview. Run the command again.');
			for (const change of changes) await safePath(change.file);
			await applyChanges(changes);
		}
		if (opts.json) console.log(JSON.stringify({ applied: !!approved, changes: summary }));
		else if (changes.length && !approved) console.log('Preview only. Use --yes to apply.');
	} catch (error) {
		if (!opts.json) throw error;
		console.log(JSON.stringify({ applied: false, error: (error as Error).message }));
		process.exitCode = 1;
	}
};
