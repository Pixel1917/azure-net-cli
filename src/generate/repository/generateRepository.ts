import path from 'node:path';
import prompts from 'prompts';
import { existsFile } from '../../utils/coreArtifacts.js';
import { writeIfNotExists } from '../../utils/fileUtils.js';
import { getContextImportPath } from '../../utils/architecture.js';
import type { planDomain } from '../domain/generateDomain.js';
import { getDomainTypes } from '../domain/DomainStructure.js';
import type { domainArtifact } from '../domain/DomainNames.js';
import { createUseCasesForRepository } from '../useCases/generateUseCases.js';
import {
	getRepositoryMeta,
	resolveDatasource,
	resolveDomainRootPath,
	resolveRepositoriesPath,
	resolveUseCasesPath,
	selectDatasource,
	selectTarget,
	type RepositorySelection
} from './RepositoryNames.js';
import { buildRepositoryContent, writeRepositoryInterface } from './RepositoryTemplates.js';
import { promptMethod } from './RepositoryPrompts.js';
import { parseMethod, type RepositoryMethod } from './RepositoryMethods.js';

type Options = RepositorySelection & {
	datasource?: string;
	methods?: string;
	useCases?: boolean;
	domainPlan?: NonNullable<Awaited<ReturnType<typeof planDomain>>>;
};
export default async function generateRepository(options: Options = {}) {
	const target = await selectTarget(options);
	if (!target) return;
	const { contextName, domainName } = target;
	const name = options.repository ?? (await prompts({ type: 'text', name: 'name', message: 'Repository name:', initial: domainName })).name;
	if (!name) return;
	const meta = getRepositoryMeta(name);
	const datasource = options.datasource ? await resolveDatasource(options.datasource) : await selectDatasource();
	if (!datasource) return;
	const domainTypes = await getDomainTypes(contextName, domainName);
	if (options.domainPlan) domainTypes.push(...options.domainPlan.files);
	const root = resolveDomainRootPath(contextName, domainName);
	const repositoryPath = path.join(resolveRepositoriesPath(contextName, domainName), meta.className + '.ts');
	if (
		(await existsFile(repositoryPath)) ||
		(await existsFile(path.join(root, 'Ports', meta.baseName + 'Repository.ts'))) ||
		domainTypes.some((t) => t.name === meta.repositoryInterfaceName)
	)
		throw new Error('Repository or port already exists: ' + name);
	const pending: ReturnType<typeof domainArtifact>[] = [];
	const methods: RepositoryMethod[] = [];
	if (options.methods !== undefined) {
		const raw = JSON.parse(options.methods);
		if (!Array.isArray(raw)) throw new Error('Expected a JSON array of methods.');
		methods.push(...raw.map(parseMethod));
	} else {
		const { count } = await prompts({ type: 'number', name: 'count', message: 'Number of methods:', initial: 1, min: 0 });
		if (count === undefined) return;
		if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid method count.');
		for (let index = 0; index < count; index++) {
			const method = await promptMethod(domainTypes, pending);
			if (!method) return;
			methods.push(method);
		}
	}
	if (new Set(methods.map((m) => m.name)).size !== methods.length) throw new Error('Duplicate method name.');
	const useCases =
		options.useCases ?? (await prompts({ type: 'confirm', name: 'create', message: 'Create UseCases?', initial: true })).create;
	if (useCases && (await existsFile(path.join(resolveUseCasesPath(contextName, domainName), meta.useCasesClassName + '.ts'))))
		throw new Error('UseCases already exist.');
	if (useCases === undefined) return;
	const contextAlias = getContextImportPath(contextName);
	const content = buildRepositoryContent({ meta, contextAlias, domainName, datasource, domainTypes, methods });
	for (const t of pending)
		if (await existsFile(path.join(root, t.layer, t.fileName + '.ts'))) throw new Error('Existing file: ' + t.fileName);
	await options.domainPlan?.apply();
	for (const t of pending) await writeIfNotExists(path.join(root, t.layer, t.fileName + '.ts'), t.content);
	if (
		!(await writeRepositoryInterface({
			contextName,
			domainName,
			meta,
			domainTypes,
			methods,
			domainFiles: pending.map((t) => t.layer + '/' + t.fileName)
		}))
	)
		throw new Error('Repository interface already exists.');
	if (!(await writeIfNotExists(repositoryPath, content))) throw new Error('Repository already exists.');
	const repositoryName = meta.className;
	const useCasesCreated = useCases && (await createUseCasesForRepository({ ...target, repositoryName }));
	return { ...target, repositoryName, useCasesName: meta.useCasesClassName, useCasesCreated, datasourceName: datasource.name };
}
