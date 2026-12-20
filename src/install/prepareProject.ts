import ts from 'typescript';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { bundleKitForSsr, enableHydratable, VITE_CONFIGS, SVELTE_CONFIGS } from '../utils/viteConfig.js';
import { mergePackageImports } from '../utils/packageImports.js';
import { resolveConfig } from '../config/resolveConfig.js';

const exportsApp = (content: string) => {
	const source = ts.createSourceFile('index.ts', content, ts.ScriptTarget.Latest, true);
	return source.statements.some((statement) => {
		if (ts.isExportDeclaration(statement) && !statement.isTypeOnly && statement.exportClause && ts.isNamedExports(statement.exportClause))
			return statement.exportClause.elements.some((item) => !item.isTypeOnly && item.name.text === 'app');
		return (
			ts.isVariableStatement(statement) &&
			statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
			statement.declarationList.declarations.some((item) => ts.isIdentifier(item.name) && item.name.text === 'app')
		);
	});
};

export const prepareProject = async () => {
	const vite = VITE_CONFIGS.find((file) => existsSync(file));
	if (!vite) throw new Error('Initialize a SvelteKit project with a Vite config first.');
	const viteSource = await readFile(vite, 'utf8');
	if (/@azure-net\/kit\/(?:edges\/)?plugin/.test(viteSource))
		throw new Error('Remove the legacy AzureNetPlugin from ' + vite + ' before installing Kit 7.');
	const legacy = SVELTE_CONFIGS.find((name) => existsSync(name));
	if (legacy) throw new Error('Move ' + legacy + ' into sveltekit() in vite.config for SvelteKit 3 before installation. No files changed.');
	const bootstrap = 'src/bootstrap/index.ts';
	if (existsSync(bootstrap) && !exportsApp(await readFile(bootstrap, 'utf8')))
		throw new Error('Existing src/bootstrap/index.ts must export a named app instance of AzureNetKitApp. No files changed.');
	for (const name of ['hooks', 'hooks.client', 'hooks.server']) {
		if (existsSync('src/' + name + '.ts') && existsSync('src/' + name + '.js'))
			throw new Error('Conflicting .js and .ts files for src/' + name);
	}
	const bundled = bundleKitForSsr(enableHydratable(viteSource));
	const config = await resolveConfig();
	if (existsSync('package.json')) await mergePackageImports(await readFile('package.json', 'utf8'));
	return {
		files: bundled === viteSource ? [] : [vite],
		config,
		apply: async () => {
			if (bundled === viteSource) return;
			if ((await readFile(vite, 'utf8')) !== viteSource) throw new Error('Config changed during installation: ' + vite);
			await writeFile(vite, bundled);
		}
	};
};
