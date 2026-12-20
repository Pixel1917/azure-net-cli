import { execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { resolveConfig } from '../config/resolveConfig.js';
import { analyze, report, type CheckOptions } from './core/CheckRunner.js';

export default async function checkProject(options: CheckOptions & { test?: boolean; build?: boolean } = {}): Promise<void> {
	const result: Awaited<ReturnType<typeof analyze>> = { rules: [], files: 0, issues: [], durationMs: 0 };
	const start = performance.now();
	try {
		const { packageManager } = await resolveConfig();
		const { scripts = {} } = JSON.parse(await fs.readFile('package.json', 'utf8'));
		const has = (name: string) => typeof scripts[name] === 'string' && scripts[name].trim();
		const run = (name: string) => {
			const command = packageManager + ' run ' + name;
			if (!options.json) console.log(command);
			execSync(command, { stdio: options.json ? ['ignore', 2, 2] : 'inherit' });
		};
		if (has('format:check')) run('format:check');
		else if (!options.json) console.log('Skipping formatting: no format:check script.');
		Object.assign(result, await analyze());
		if (!has('lint'))
			result.issues.push({
				rule: 'project',
				file: 'package.json',
				line: 1,
				message: 'Skipping lint: no lint script.',
				severity: 'warning'
			});
		for (const script of ['check', ...(options.test ? ['test'] : []), ...(options.build ? ['build'] : [])]) {
			if (!has(script))
				result.issues.push({
					rule: 'project',
					file: 'package.json',
					line: 1,
					message: 'Missing required package.json script: ' + script,
					severity: 'error'
				});
		}
		if (!result.issues.some((i) => i.severity === 'error' || options.strict)) {
			if (has('lint')) run('lint');
			run('check');
			if (options.test) run('test');
			if (options.build) run('build');
		}
	} catch (error) {
		result.issues.push({ rule: 'project', file: 'package.json', line: 1, message: String(error), severity: 'error' });
	}
	result.rules.push('project');
	result.durationMs = Math.round(performance.now() - start);
	report(result, options);
}
