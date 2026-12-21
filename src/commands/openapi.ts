import type { Command } from 'commander';

export const registerOpenApi = (program: Command) => {
	const api = program.command('openapi').description('Import OpenAPI 3 contracts and check generated bindings');
	for (const action of ['init', 'inspect', 'generate', 'diff', 'sync', 'check']) {
		const cmd = api.command(action).option('--json', 'Machine-readable output');
		if (action !== 'init') cmd.option('--source <name-or-path>', 'Configured source, file or URL');
		if (['generate', 'inspect'].includes(action)) cmd.option('--tag <tag>');
		if (['generate', 'diff', 'sync', 'check'].includes(action))
			cmd.option('--context <name>').option('--aggregate <name>').option('--name <name>', 'Repository base name');
		if (['init', 'generate', 'sync'].includes(action)) cmd.option('--dry-run', 'Preview without writing');
		if (['generate', 'sync'].includes(action)) cmd.option('-y, --yes', 'Apply changes without prompting');
		if (action === 'generate')
			cmd
				.option('--operation <id>', 'Operation ID or METHOD /path; repeat to select multiple', (v: string, ids: string[] = []) => [
					...ids,
					v
				])
				.option('--datasource <name>')
				.option('--boundary <name>')
				.option('--scope <name>')
				.option('--presenter')
				.option('--no-presenter')
				.option('--validators')
				.option('--no-composition');
		if (action === 'inspect')
			cmd.option('--sources', 'List configured source names').option('--schema <name>', 'Inspect a component schema');
		if (action === 'check') cmd.option('--breaking-only');
		cmd.action(async (options, command: Command) => {
			const explicit = Object.fromEntries(Object.entries(options).filter(([key]) => command.getOptionValueSource(key) === 'cli'));
			try {
				await (await import('../openapi/Command.js')).execute(action, explicit);
			} catch (error) {
				if (!options.json) throw error;
				process.exitCode = 1;
				console.log(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
			}
		});
	}
};
