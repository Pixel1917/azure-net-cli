import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { skills } from './Skills.js';

export const clients = ['codex', 'claude', 'cursor', 'copilot', 'windsurf', 'other'] as const;
type Action = 'install' | 'update' | 'doctor' | 'remove';
const state = '.azure-net/ai.json';
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const read = (file: string) => {
	let path = '.';
	for (const segment of file.split('/')) {
		path = join(path, segment);
		const stat = lstatSync(path, { throwIfNoEntry: false });
		if (!stat) return undefined;
		if (stat.isSymbolicLink() || (!stat.isDirectory() && path !== file)) throw Error('Unsafe path: ' + file);
		if (path === file && (!stat.isFile() || stat.nlink !== 1)) throw Error('Expected regular file: ' + file);
	}
	return readFileSync(file, 'utf8');
};
const write = (file: string, text: string, existing: boolean) => {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text, { flag: existing ? 'w' : 'wx' });
};
const filesFor = (targets: string[]) => {
	const files = new Map<string, string>();
	const args = ['-y', '@azure-net/mcp@7.0.0-next.0'];
	const config = { command: 'npx', args };
	const json = (data: unknown) => JSON.stringify(data, null, 2) + '\n';
	for (const client of targets) {
		if (!clients.some((name) => name === client)) throw Error('Unknown AI client: ' + client);
		const folder = client === 'claude' || client === 'cursor' || client === 'windsurf' ? '.' + client : '.agents';
		for (const [name, text] of Object.entries(skills)) files.set(folder + '/skills/' + name + '/SKILL.md', text);
		if (client === 'codex')
			files.set('.codex/config.toml', '[mcp_servers.azure-net]\ncommand = "npx"\nargs = ' + JSON.stringify(args) + '\n');
		else if (client === 'copilot') files.set('.vscode/mcp.json', json({ servers: { 'azure-net': { type: 'stdio', ...config } } }));
		else
			files.set(
				client === 'cursor' ? '.cursor/mcp.json' : client === 'windsurf' ? '.windsurf/azure-net.example.json' : '.mcp.json',
				json({ mcpServers: { 'azure-net': config } })
			);
	}
	files.set(
		'AGENTS.md',
		'# AzureNetKit 7\n\nRead the azure-net-kit skill before changing application code. Prefer installed types, existing project conventions and local CLI generators. Check architecture with azure-net check internal --json. See https://svelte.kit.azure-net.ru/llms.txt for guides.\n'
	);
	return files;
};
export function manageAi(action: Action, requested: string[] = [], dry = false) {
	const previous = read(state);
	if (previous === undefined && action !== 'install') throw Error('Run azure-net add ai first.');
	const saved: { clients: string[]; hashes: Record<string, string> } =
		previous === undefined ? { clients: [], hashes: {} } : JSON.parse(previous);
	if (!Array.isArray(saved.clients) || !saved.hashes) throw Error('Invalid ' + state);
	const targets = [...new Set([...saved.clients, ...requested])];
	if (!targets.length) throw Error('Choose a client, e.g. --codex');
	const files = filesFor(targets);
	const current = new Map([...files.keys()].map((file) => [file, read(file)]));
	const hashes: Record<string, string> = {};
	let healthy = true;
	for (const [file, text] of files) {
		const before = current.get(file);
		const owned = before !== undefined && digest(before) === saved.hashes[file];
		if (before !== undefined && !owned) {
			console.log('Preserved unmanaged or modified file:', file);
			if (file.endsWith('.json') || file.endsWith('.toml')) console.log('Merge manually if needed:\n' + text);
			if (file !== 'AGENTS.md') healthy = false;
			continue;
		}
		if (action === 'remove') {
			if (owned) {
				console.log('Remove', file);
				if (!dry) unlinkSync(file);
			}
			continue;
		}
		hashes[file] = digest(text);
		if (before === text) continue;
		const status = before === undefined ? 'Missing' : 'Outdated';
		if (action === 'doctor') {
			healthy = false;
			console.log(status, file);
			continue;
		}
		console.log(before === undefined ? 'Create' : 'Update', file);
		if (!dry) write(file, text, owned);
	}
	if (action === 'doctor') {
		if (!healthy) throw Error('AI setup needs attention.');
		console.log('Managed AI files OK:', targets.join(', '));
	} else if (!dry) {
		if (action === 'remove') unlinkSync(state);
		else write(state, JSON.stringify({ clients: targets, hashes }, null, 2) + '\n', previous !== undefined);
	}
	if (action !== 'remove' && targets.includes('windsurf'))
		console.log('Windsurf: merge .windsurf/azure-net.example.json into your user MCP configuration.');
}
