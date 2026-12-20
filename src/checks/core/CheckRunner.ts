import path from 'node:path';
import { ProjectAnalysis, type Rule } from './ProjectAnalysis.js';
import { structure } from '../rules/Structure.js';
import { boundaries } from '../rules/Boundaries.js';
import { domain } from '../rules/Domain.js';
import { composition } from '../rules/Composition.js';
import { presentation } from '../rules/Presentation.js';
import { functions } from '../rules/Functions.js';
import { imports } from '../rules/Imports.js';
import { runtime } from '../rules/Runtime.js';
import { routes } from '../rules/Routes.js';
import { kitApi } from '../rules/KitApi.js';
import type { Issue } from '../architecture.js';

export const rules: Record<string, Rule> = {
	structure,
	boundaries,
	domain,
	composition,
	presentation,
	functions,
	imports,
	runtime,
	routes
};
export type CheckOptions = { json?: boolean; strict?: boolean };
export type Diagnostic = Issue & { rule: string; severity: 'error' | 'warning' };
export const analyze = async (name = 'internal') => {
	const start = performance.now();
	const issues: Diagnostic[] = [];
	const tasks = name === 'internal' ? rules : { [name]: name === 'kit-api' ? kitApi : rules[name]! };
	let files = 0;
	try {
		const project = await ProjectAnalysis.load(name === 'structure');
		files = project.sources.size || project.files.size;
		for (const [rule, run] of Object.entries(tasks)) {
			try {
				for (const issue of run(project))
					issues.push({ ...issue, file: path.relative(process.cwd(), issue.file), severity: issue.severity ?? 'error', rule });
			} catch (e) {
				issues.push({ rule, file: 'src', line: 1, severity: 'error', message: String(e) });
			}
		}
	} catch (e) {
		issues.push({ rule: name, file: 'src', line: 1, severity: 'error', message: String(e) });
	}
	issues.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
	return { rules: Object.keys(tasks), files, issues, durationMs: Math.round(performance.now() - start) };
};
export const report = (result: Awaited<ReturnType<typeof analyze>>, options: CheckOptions = {}) => {
	const { issues, files, durationMs } = result;
	const errors = issues.filter((i) => i.severity === 'error').length;
	const warnings = issues.length - errors;
	const passed = errors === 0 && (!options.strict || !warnings);
	if (options.json) console.log(JSON.stringify({ ...result, errors, warnings, passed }));
	else {
		for (const rule of result.rules) {
			const messages = issues.filter((i) => i.rule === rule);
			if (!messages.length) {
				console.log('✓ ' + rule);
				continue;
			}
			for (const issue of messages) {
				const print = issue.severity === 'error' ? console.error : console.warn;
				print(
					`${issue.file}:${issue.line}${issue.column ? ':' + issue.column : ''} [${rule}] ${issue.severity}: ${issue.message}${issue.suggestion ? ' ' + issue.suggestion : ''}`
				);
			}
		}
		console.log(`${files} files · ${errors} errors · ${warnings} warnings · ${durationMs} ms`);
	}
	if (!passed) process.exitCode = 1;
	return passed;
};
export const runCheck = async (name: string, options: CheckOptions = {}) => report(await analyze(name), options);
