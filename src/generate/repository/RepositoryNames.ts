import path from 'node:path';
import fs from 'node:fs/promises';
import prompts from 'prompts';
import ts from 'typescript';
import { getAggregatePath, normalizePascalName, selectContext, selectAggregate, SHARED_CONTEXT } from '../../utils/architecture.js';
import { discoverHttpSources, httpSourcePath, httpSourceImport, datasourceName } from '../../utils/httpSources.js';

export type RepositorySelection = { context?: string; aggregate?: string; repository?: string };
export type DatasourceInfo = { name: string; importPath: string; interfaceName?: string };
export const getRepositoryMeta = (raw: string) => {
	const normalized = normalizePascalName(raw);
	const baseName = normalized.replace(/Repository$/, '');
	if (!baseName) throw new Error('A repository name is required');
	return {
		baseName,
		className: baseName + 'Repository',
		repositoryInterfaceName: 'I' + baseName + 'Repository',
		useCasesClassName: baseName + 'UseCases'
	};
};
export type RepositoryMeta = ReturnType<typeof getRepositoryMeta>;
export const selectTarget = async (options: RepositorySelection) => {
	const raw = options.context ?? (await selectContext());
	if (!raw) return;
	const contextName = normalizePascalName(raw);
	if (contextName === SHARED_CONTEXT) throw new Error('SharedKernel cannot contain repositories.');
	const aggregate = options.aggregate ?? (await selectAggregate(contextName));
	if (!aggregate) return;
	return { contextName, domainName: normalizePascalName(aggregate) };
};
export const selectRepository = async (options: RepositorySelection) => {
	const target = await selectTarget(options);
	if (!target) return;
	const names = (await getAvailableTsNames(resolveRepositoriesPath(target.contextName, target.domainName))).filter((n) =>
		n.endsWith('Repository')
	);
	if (!names.length) throw new Error('No repositories found in this aggregate.');
	const repositoryName = options.repository
		? getRepositoryMeta(options.repository).className
		: (
				await prompts({
					type: 'select',
					name: 'repository',
					message: 'Repository:',
					choices: names.map((value) => ({ title: value, value }))
				})
			).repository;
	if (!repositoryName) return;
	if (!names.includes(repositoryName)) throw new Error('Unknown repository: ' + repositoryName);
	return { ...target, repositoryName };
};
export const resolveRepositoriesPath = (contextName: string, aggregate = contextName): string =>
	path.join(getAggregatePath(contextName, aggregate), 'Infrastructure/Repositories');
export const resolveDomainRootPath = (contextName: string, aggregate = contextName): string =>
	path.join(getAggregatePath(contextName, aggregate), 'Domain');
export const resolveUseCasesPath = (contextName: string, aggregate = contextName): string =>
	path.join(getAggregatePath(contextName, aggregate), 'Application/UseCases');

export const getAvailableTsNames = async (targetPath: string): Promise<string[]> => {
	try {
		const files = await fs.readdir(targetPath);
		return files
			.filter((item) => item.endsWith('.ts') && !item.endsWith('.d.ts') && item !== 'index.ts')
			.map((item) => item.replace(/\.ts$/, ''));
	} catch {
		return [];
	}
};

export const resolveDatasource = async (name: string): Promise<DatasourceInfo> => {
	const normalized = datasourceName(name);
	const file = path.join(httpSourcePath(normalized), 'Datasource.ts');
	let text: string;
	try {
		text = await fs.readFile(file, 'utf8');
	} catch {
		throw new Error('Datasource file not found: ' + file + '. Create it with core datasource.');
	}
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
	const interfaceName = 'I' + normalized;
	const exported = (node: ts.ClassDeclaration | ts.InterfaceDeclaration) =>
		node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
	if (
		!source.statements.some((n) => ts.isInterfaceDeclaration(n) && n.name.text === interfaceName && exported(n)) ||
		!source.statements.some((n) => ts.isClassDeclaration(n) && n.name?.text === normalized && exported(n))
	)
		throw new Error('Datasource must export class ' + normalized + ' and interface ' + interfaceName + ': ' + file);
	return { name: normalized, interfaceName, importPath: httpSourceImport(normalized) };
};

export const selectDatasource = async (): Promise<DatasourceInfo | null> => {
	const names = await discoverHttpSources(true);
	if (!names.length) {
		console.error('No datasources found in app/ApplicationCore/Http. Create a core datasource first.');
		return null;
	}
	const { datasource } = await prompts({
		type: 'select',
		name: 'datasource',
		message: 'Select HTTP datasource:',
		choices: names.map((name) => ({ title: name, value: name })),
		initial: 0
	});
	if (!datasource) return null;
	return resolveDatasource(datasource);
};
