import type { Command } from 'commander';
import { clients, manageAi } from '../ai/Manage.js';

export const registerAi = (program: Command) => {
	const add = program.command('add').description('Add optional integrations');
	add
		.command('eslint')
		.option('--strict')
		.option('--dry-run')
		.option('--json')
		.description('Enable Azure-Net in ESLint flat config')
		.action(async (options) => (await import('../eslint/install.js')).install(options));
	const install = add.command('ai').description('Install project skills and local MCP configuration');
	for (const name of clients) install.option('--' + name, 'Enable ' + name);
	install.option('--dry-run').action(async (options) => {
		let selected = clients.filter((key) => options[key]);
		if (!selected.length && process.stdin.isTTY) {
			const { default: prompts } = await import('prompts');
			selected = (
				await prompts({
					type: 'multiselect',
					name: 'targets',
					message: 'AI clients',
					choices: clients.map((value) => ({ title: value, value }))
				})
			).targets;
			if (!selected?.length) return;
		}
		manageAi('install', selected, options.dryRun);
	});
	const group = program.command('ai').description('Manage project skills and MCP configuration');
	for (const action of ['update', 'doctor', 'remove'] as const)
		group
			.command(action)
			.option('--dry-run')
			.action((options) => manageAi(action, [], options.dryRun));
};
