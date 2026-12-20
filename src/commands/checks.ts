import type { Command } from 'commander';

export const registerChecks = (program: Command) => {
	const check = program.command('check').description('Validate architecture and project quality');
	const checks = {
		structure: 'Check directories, file names and app boundaries',
		boundaries: 'Check imports between architectural layers',
		domain: 'Check domain contracts, DTOs and exports',
		composition: 'Check composition roots and dependency cycles',
		presentation: 'Check scopes, presenters, validators and providers',
		functions: 'Find forbidden declarations and standalone functions',
		imports: 'Check local module imports',
		runtime: 'Check Kit hooks, app registration and SSR lifecycle',
		routes: 'Compare router registrations with SvelteKit pages',
		'kit-api': 'Find removed Kit APIs during migration to v7',
		internal: 'Run all architectural checks without project scripts',
		project: 'Run architecture checks and project scripts'
	};
	for (const [name, description] of Object.entries(checks)) {
		const cmd = check
			.command(name)
			.description(description)
			.option('--strict', 'Fail on warnings')
			.option('--json', 'Write diagnostics as JSON');
		if (name === 'project') cmd.option('--test', 'Run tests').option('--build', 'Run build');
		cmd.action(async (options) => {
			if (name === 'project') await (await import('../checks/checkProject.js')).default(options);
			else await (await import('../checks/core/CheckRunner.js')).runCheck(name, options);
		});
	}
};
