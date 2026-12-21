import fs from 'node:fs/promises';
import ts from 'typescript';
import { applyChanges, current, parseSource, type FileChange } from '../utils/fileChanges.js';

export const install = async (options: { dryRun?: boolean; strict?: boolean; json?: boolean }) => {
	const changes: FileChange[] = [];
	const files = (await fs.readdir('.')).filter((name) => /^eslint\.config\.[cm]?[jt]s$/.test(name));
	const file = files[0] ?? 'eslint.config.mjs';
	const preset = options.strict ? 'strict' : 'recommended';
	const manual = 'Add ...azureNet.configs.' + preset + ' manually with import azureNet from "@azure-net/cli/eslint"';
	if (files.length > 1 || /\.c[jt]s$/.test(file)) throw new Error(manual);
	const original = await current(file);
	const code =
		original ??
		`import ts from 'typescript-eslint';
import svelte from 'eslint-plugin-svelte';

export default [
 ...ts.configs.recommended,
 ...svelte.configs.recommended,
 { files: ['**/*.svelte'], languageOptions: { parserOptions: { parser: ts.parser } } }
];
`;
	const source = parseSource(file, code);
	const existing = source.statements.find(
		(stmt) =>
			ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.moduleSpecifier.text === '@azure-net/cli/eslint'
	);
	const target = source.statements.find(ts.isExportAssignment)?.expression;
	const array =
		target && ts.isArrayLiteralExpression(target)
			? target
			: target &&
				  ts.isCallExpression(target) &&
				  target.expression.getText() === 'defineConfig' &&
				  target.arguments.length === 1 &&
				  ts.isArrayLiteralExpression(target.arguments[0]!)
				? target.arguments[0]
				: undefined;
	if (!array) throw new Error(manual);
	if (existing) {
		if (!ts.isImportDeclaration(existing) || !existing.importClause?.name) throw new Error(manual);
		const prefix = existing.importClause.name.text + '.configs.';
		const spread = array.elements.find(
			(el) => ts.isSpreadElement(el) && ['recommended', 'strict'].some((key) => el.expression.getText() === prefix + key)
		);
		if (!spread) throw new Error(manual);
		if (options.strict && spread.getText() === '...' + prefix + 'recommended')
			changes.push({ file, original, updated: code.slice(0, spread.getStart()) + '...' + prefix + 'strict' + code.slice(spread.end) });
	} else {
		if (/\bazureNet\b/.test(code) || code.startsWith('#!')) throw new Error(manual);
		const pos = array.getStart() + 1;
		changes.push({
			file,
			original,
			updated:
				"import azureNet from '@azure-net/cli/eslint';\n" + code.slice(0, pos) + '\n ...azureNet.configs.' + preset + ',' + code.slice(pos)
		});
	}
	const manifest = await current('package.json');
	if (!manifest) throw new Error('Run inside a project with package.json');
	const pkg = JSON.parse(manifest);
	const needed: Record<string, string> = { eslint: '^10.17.0' };
	if (!original) Object.assign(needed, { 'typescript-eslint': '^8.76.0', 'eslint-plugin-svelte': '^3.24.1' });
	const missing = Object.keys(needed).filter((dep) => !pkg.dependencies?.[dep] && !pkg.devDependencies?.[dep]);
	for (const dep of missing) (pkg.devDependencies ??= {})[dep] = needed[dep];
	if (missing.length || !pkg.scripts?.lint) {
		(pkg.scripts ??= {}).lint ??= 'eslint src';
		changes.push({
			file: 'package.json',
			original: manifest,
			updated: JSON.stringify(pkg, null, manifest.match(/\n([ \t]+)"/)?.[1] ?? 2) + '\n'
		});
	}
	if (!options.dryRun) await applyChanges(changes);
	const result = { dryRun: !!options.dryRun, files: changes.map((c) => c.file), install: missing };
	console.log(
		options.json
			? JSON.stringify(result)
			: [...result.files, ...(missing.length ? ['Install dependencies with your package manager'] : [])].join('\n') || 'Already configured'
	);
};
