import type { Command } from 'commander';
import { handler } from './handler.js';

export const registerProject = (program: Command) => {
	program
		.command('commit')
		.description('Interactively commit staged changes')
		.action(handler(() => import('../git/commit.js')));
	program
		.command('push')
		.description('Check, stage, commit and push')
		.option('--no-check', 'Skip project checks')
		.action(async (options) => (await import('../git/push.js')).default(options));
	program
		.command('prettier-config')
		.description('Install recommended Prettier configuration, without packages')
		.action(handler(() => import('../plugins/prettierConfig.js')));
	program
		.command('folders-update')
		.description('Add missing architecture folders and configured app boundaries')
		.action(handler(() => import('../init/initStructure.js')));
	const hooks = program.command('git-hooks').description('Manage the Azure-Net pre-commit check');
	hooks.command('add').action(async () => {
		await (await import('../git/hooks.js')).addGitHooks();
	});
	hooks.command('remove').action(async () => {
		await (await import('../git/hooks.js')).removeGitHooks();
	});
	program
		.command('migrate')
		.description('Plan/migrate legacy architecture with backups and a report')
		.option('--dry-run', 'Only show the migration plan')
		.option('-y, --yes', 'Apply without confirmation')
		.action(async (options) => {
			await (await import('../migrate/migrate.js')).default(options);
		});
	program
		.command('install')
		.command('fresh')
		.description('Configure a new application interactively')
		.option('-y, --yes', 'Install the minimal runtime without optional prompts')
		.option('--dry-run', 'Preview the minimal installation without writing files')
		.action(async (options) => (await import('../install/installFresh.js')).default(options));
	const format = program.command('format').description('Normalize project source');
	format
		.command('imports')
		.description('Order imports throughout src')
		.option('--dry-run', 'Preview without writing')
		.action(async (options) => {
			await (await import('../format/formatImports.js')).default(options);
		});
	format
		.command('domain')
		.description('Normalize domain interface and enum names with reference updates')
		.option('--context <name>', 'Select a context without prompting')
		.option('--all', 'Select all contexts')
		.option('--format-types', 'Convert nullable interface fields to optional and add local missing-type placeholders')
		.option('--dry-run', 'Print changes without writing files')
		.option('-y, --yes', 'Apply the printed plan without confirmation')
		.action(async (options) => {
			await (await import('../format/formatDomain.js')).default(options);
		});
};
