import fs from 'node:fs/promises';
import path from 'node:path';
import prompts from 'prompts';

import { selectAggregate, getAggregatePath, getContextImportPath, selectContext, normalizePascalName } from '../../utils/architecture.js';
import {
	findRepositoryByInterface,
	parseProviderInfo,
	parseUseCasesInfo,
	parseRepositoryHttpMethods,
	parseRepositoryInterfaceMethods,
	getCompositionFile,
	resolveDomainInterfaceFile
} from './PresenterSource.js';
import { scopePath, type ScopeOptions } from '../scope/generateScope.js';
import { planBinding, withImports } from '../scope/ScopeEditor.js';
import { applyChanges, current, type FileChange } from '../../utils/fileChanges.js';
import { planValidators } from '../validator/generateValidator.js';
import { renderMethods, presenterMode, selectMode, type PresenterMode } from './PresenterTemplates.js';
import { existingPresenter, selectMissing } from './generatePresenterMethod.js';
export type GeneratePresenterOptions = ScopeOptions & {
	constraints?: Record<string, string[]>;
	contextName?: string;
	aggregateName?: string;
	useCasesName?: string;
	presenterName?: string;
	validators?: boolean;
	mode?: PresenterMode;
	add?: boolean;
	method?: string;
	all?: boolean;
};
export default async function generatePresenter(options: GeneratePresenterOptions = {}): Promise<void> {
	let contextName: string | null = options.contextName ? normalizePascalName(options.contextName) : null;
	if (!contextName) {
		contextName = await selectContext('Select context for presenter:');
	}
	if (!contextName) {
		process.exitCode = 1;
		return;
	}

	const aggregateName = options.aggregateName ? normalizePascalName(options.aggregateName) : await selectAggregate(contextName);
	if (!aggregateName) return;
	const appProviderFile = await getCompositionFile(contextName);
	if (!appProviderFile) {
		console.error('❌ Composition file was not found.');
		process.exitCode = 1;
		return;
	}

	const appProviderContent = await fs.readFile(appProviderFile, 'utf-8');
	const providerInfo = parseProviderInfo(appProviderContent);

	const useCasesPath = path.join(getAggregatePath(contextName, aggregateName), 'Application', 'UseCases');
	let useCasesFiles: string[] = [];
	try {
		useCasesFiles = (await fs.readdir(useCasesPath))
			.filter((item) => item.endsWith('.ts') && item !== 'index.ts')
			.map((item) => item.replace(/\.ts$/, ''));
	} catch {
		// ignore
	}

	const registeredUseCases = useCasesFiles.filter((item) => [...providerInfo.services.values()].includes(item));
	if (!registeredUseCases.length) {
		console.error('❌ No registered UseCases were found in Composition register().');
		process.exitCode = 1;
		return;
	}

	let useCasesName = options.useCasesName ? normalizePascalName(options.useCasesName).replace(/(UseCases)?$/, 'UseCases') : '';
	if (!useCasesName) {
		const { selectedUseCases } = await prompts({
			type: 'select',
			name: 'selectedUseCases',
			message: 'Select UseCases:',
			choices: registeredUseCases.map((item) => ({ title: item, value: item })),
			initial: 0
		});
		useCasesName = String(selectedUseCases ?? '');
	}

	if (!useCasesName) return;
	if (!registeredUseCases.includes(useCasesName)) {
		console.error(`❌ UseCases "${useCasesName}" is not registered in Composition.`);
		process.exitCode = 1;
		return;
	}

	const serviceKeys = [...providerInfo.services.entries()].filter(([, className]) => className === useCasesName).map(([key]) => key);
	let serviceName = serviceKeys[0]!;
	if (serviceKeys.length > 1) {
		const answer = await prompts({
			type: 'select',
			name: 'service',
			message: 'Select registered service:',
			choices: serviceKeys.map((key) => ({ title: key, value: key }))
		});
		if (!answer.service) return;
		serviceName = String(answer.service);
	}

	const useCasesFile = path.join(useCasesPath, `${useCasesName}.ts`);
	const useCasesContent = await fs.readFile(useCasesFile, 'utf-8');
	const useCasesInfo = parseUseCasesInfo(useCasesContent);
	if (!useCasesInfo.repositoryInterfaceName || !useCasesInfo.domainName) {
		console.error('❌ Unable to parse repository interface import from UseCases.');
		process.exitCode = 1;
		return;
	}

	const repositoryInfo = await findRepositoryByInterface(contextName, aggregateName, useCasesInfo.repositoryInterfaceName);
	if (!repositoryInfo) {
		console.error(`❌ Repository implementing ${useCasesInfo.repositoryInterfaceName} was not found.`);
		process.exitCode = 1;
		return;
	}

	const repositoryHttpMethods = parseRepositoryHttpMethods(repositoryInfo.content);
	const domainPortsInterfacePath = await resolveDomainInterfaceFile({
		contextName,
		domainName: aggregateName,
		interfaceName: useCasesInfo.repositoryInterfaceName
	});
	if (!domainPortsInterfacePath) {
		console.error(
			`❌ Repository interface "${useCasesInfo.repositoryInterfaceName}" was not found in ${path.join(
				process.cwd(),
				'src',
				'app',
				'Contexts',
				contextName,
				'Domain',
				'Ports'
			)}`
		);
		process.exitCode = 1;
		return;
	}
	const repositoryInterfaceContent = await fs.readFile(domainPortsInterfacePath, 'utf-8');
	const repositoryMethods = parseRepositoryInterfaceMethods(repositoryInterfaceContent, useCasesInfo.repositoryInterfaceName).filter(
		(method) => useCasesInfo.mirror || useCasesInfo.methods.includes(method.name)
	);

	const raw =
		options.presenterName ??
		(
			await prompts({
				type: 'text',
				name: 'name',
				message: 'Presenter name:',
				initial: useCasesName.replace(/UseCases$/, '') + 'Presenter'
			})
		).name;
	if (raw === undefined) return;
	const name = normalizePascalName(raw || useCasesName.replace(/UseCases$/, ''));
	const presenter = name.endsWith('Presenter') ? name : name + 'Presenter';
	const root = await scopePath(options);
	if (!root) return;
	const file = path.join(root, presenter + '.ts');
	const original = await current(file);
	if (!options.add && original !== null) {
		console.log('Presenter already exists; not overwritten.');
		return;
	}
	if (options.add && original === null) throw new Error('Presenter not found: ' + file);
	const existing = original === null ? undefined : existingPresenter(original, presenter, useCasesName);
	const methods = existing ? await selectMissing(repositoryMethods, existing.names, options.method, options.all) : repositoryMethods;
	if (existing && !methods.length) return;
	const mode = options.mode === undefined ? await selectMode() : presenterMode(options.mode);
	if (!mode) return;
	const alias = getContextImportPath(contextName) + '/' + aggregateName;
	const rendered = await renderMethods(methods, repositoryHttpMethods, alias + '/Domain', mode, options.validators);
	if (!rendered) return;
	const { body, imports, types } = rendered;
	const changes: FileChange[] = [];
	let content: string;
	if (existing) content = existing.append(body);
	else {
		changes.push(await planBinding(root, contextName, presenter, serviceName));
		imports.push({ from: alias + '/Application/UseCases/' + useCasesName, names: ['I' + useCasesName], typeOnly: true });
		content = '\nexport class ' + presenter + ' {\n\tconstructor(private readonly useCases: I' + useCasesName + ') {}\n\n' + body + '\n}\n';
	}
	changes.push({ file, original, updated: withImports(content, imports) });
	changes.push(...(await planValidators(root, contextName, aggregateName, types, options.constraints)));
	await applyChanges(changes);
	console.log('Presenter ' + (existing ? 'updated' : 'generated') + ': ' + file);
}
