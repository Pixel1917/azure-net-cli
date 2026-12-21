import type { Command } from 'commander';

export const registerSmart = (program: Command, generate: Command) => {
	const select = (cmd: Command) => cmd.option('--context <name>').option('--aggregate <name>').option('--repository <name>');
	select(program.command('inspect').description('Inspect repository contracts and missing layers'))
		.option('--json')
		.action(async (opts) => (await import('../smart/Run.js')).run('inspect', opts));
	const write = (cmd: Command) => select(cmd).option('--dry-run').option('--yes').option('--json');
	const forward = (cmd: Command) =>
		write(cmd)
			.option('--datasource <name>')
			.option('--methods <json>', 'HTTP mappings: [{name,httpMethod,route}]')
			.option('--boundary <name>')
			.option('--scope <name>')
			.option('--presenter <name>')
			.option('--mode <mode>')
			.option('--validators');
	write(generate.command('port [name]').description('Extract a missing domain port from explicitly typed public methods')).action(
		async (name, opts) => (await import('../smart/Run.js')).run('port', { ...opts, repository: name ?? opts.repository })
	);
	forward(generate.command('from-port [name]').description('Build the application layers from one domain port')).action(
		async (name, opts) => (await import('../smart/Run.js')).run('from-port', { ...opts, repository: name ?? opts.repository })
	);
	forward(program.command('sync [part]').description('Complete repository, use-cases, composition, presenter or validator'))
		.option('--command <name>')
		.action(async (part, opts) => {
			if (part && !['all', 'repository', 'use-cases', 'composition', 'presenter', 'validator'].includes(part))
				throw Error('Unknown sync target: ' + part);
			await (await import('../smart/Run.js')).run(part ?? 'all', opts);
		});
};
