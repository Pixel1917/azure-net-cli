import fs from 'node:fs';
import path from 'node:path';
import type { ESLint, Linter, Rule, SourceCode } from 'eslint';
import { configNames, createResolver, type Issue } from '../checks/architecture.js';
import { ProjectAnalysis, type Rule as Check } from '../checks/core/ProjectAnalysis.js';
import { boundaries } from '../checks/rules/Boundaries.js';
import { domain } from '../checks/rules/Domain.js';
import { functions } from '../checks/rules/Functions.js';
import { imports } from '../checks/rules/Imports.js';
import { presentation } from '../checks/rules/Presentation.js';
import { structure } from '../checks/rules/Structure.js';
import { runtime } from '../checks/rules/Runtime.js';
import { kitApi } from '../checks/rules/KitApi.js';

const cache = new WeakMap<SourceCode, { project: ProjectAnalysis; results: Map<Check, Issue[]> }>();
const resolvers = new Map<string, { files: Set<string>; stamp: string; resolve: ProjectAnalysis['resolve'] }>();
const stamp = (files: Set<string>) =>
	[...files]
		.map((file) => {
			const stat = fs.statSync(file, { throwIfNoEntry: false, bigint: true });
			return stat ? stat.mtimeNs + ':' + stat.ctimeNs + ':' + stat.size : '-';
		})
		.join('/');
const resolver = (root: string) => {
	const entry = resolvers.get(root);
	if (entry && entry.stamp === stamp(entry.files)) return entry.resolve;
	const files = new Set(configNames.map((name) => path.join(root, name)));
	const resolve = createResolver(root, undefined, files);
	if (resolvers.size >= 32) resolvers.clear();
	resolvers.set(root, { files, stamp: stamp(files), resolve });
	return resolve;
};
const rule = (check: Check, filter?: (issue: Issue) => boolean): Rule.RuleModule => ({
	meta: { type: 'problem', schema: [] },
	create(context) {
		return {
			Program() {
				const file = path.resolve(context.cwd, context.filename);
				const at = file.lastIndexOf(path.sep + 'src' + path.sep);
				if (at < 0) return;
				const source = context.sourceCode;
				let entry = cache.get(source);
				if (!entry || !entry.project.files.has(file)) {
					const root = file.slice(0, at) || path.sep;
					entry = { project: ProjectAnalysis.single(file, source.text, path.join(root, 'src'), resolver(root)), results: new Map() };
					cache.set(source, entry);
				}
				const issues = entry.results.get(check) ?? check(entry.project);
				entry.results.set(check, issues);
				for (const issue of issues) {
					if (issue.file !== file && !entry.project.dirs.has(issue.file)) continue;
					if (filter && !filter(issue)) continue;
					context.report({ loc: { line: issue.line, column: (issue.column ?? 1) - 1 }, message: issue.message });
				}
			}
		};
	}
});
const spacing: Rule.RuleModule = {
	meta: { type: 'layout', fixable: 'whitespace', schema: [] },
	create(context) {
		return {
			Program(node) {
				const body = node.body;
				const next = body.findIndex((stmt) => stmt.type !== 'ImportDeclaration');
				if (next <= 0) return;
				const prev = body[next - 1]!,
					after = body[next]!;
				const gap = context.sourceCode.text.slice(prev.range![1], after.range![0]);
				if (!/^[ \t]*\r?\n[ \t]*$/.test(gap)) return;
				context.report({
					node: after,
					message: 'Separate imports from code with a blank line',
					fix: (fixer) => fixer.insertTextAfter(prev, gap.includes('\r') ? '\r\n' : '\n')
				});
			}
		};
	}
};
const rules = {
	'no-invalid-dependencies': rule(boundaries),
	'no-function-declaration': rule(functions, (i) => i.kind === 'declaration'),
	'no-standalone-functions': rule(functions, (i) => i.kind === 'standalone'),
	'scope-root': rule(presentation),
	domain: rule(domain),
	structure: rule(structure),
	runtime: rule(runtime),
	imports: rule(imports),
	'kit-api': rule(kitApi),
	'import-spacing': spacing
};
const plugin: ESLint.Plugin = { meta: { name: '@azure-net/cli' }, rules };
const preset = (strict: boolean): Linter.Config[] => [
	{
		name: 'azure-net/' + (strict ? 'strict' : 'recommended'),
		files: ['**/src/**/*.{js,mjs,cjs,ts,tsx,jsx,mts,cts,svelte}'],
		plugins: { 'azure-net': plugin },
		rules: Object.fromEntries(
			Object.keys(rules)
				.filter((name) => strict || !['kit-api', 'imports', 'import-spacing'].includes(name))
				.map((name) => ['azure-net/' + name, 'error' as const])
		)
	}
];
export const configs: Record<'recommended' | 'strict', Linter.Config[]> = { recommended: preset(false), strict: preset(true) };
const azureNet: ESLint.Plugin & { configs: typeof configs } = Object.assign(plugin, { configs });
export default azureNet;
