import path from 'node:path';
import prompts from 'prompts';
import { getAggregatePath, normalizePascalName, selectContext, selectAggregate, SHARED_CONTEXT } from '../../utils/architecture.js';
import { existsFile } from '../../utils/coreArtifacts.js';
import { writeIfNotExists } from '../../utils/fileUtils.js';
import { domainArtifact, suffixes, type Category } from './DomainNames.js';
import { ensureDomainScaffold, getDomainTypes } from './DomainStructure.js';

export const planDomain = async (options: { contextName?: string; aggregateName?: string } = {}) => {
	const context = options.contextName ?? (await selectContext());
	if (!context) return;
	const contextName = normalizePascalName(context);
	if (contextName === SHARED_CONTEXT) throw new Error('SharedKernel cannot contain aggregates.');
	const aggregate = options.aggregateName ?? (await selectAggregate(contextName));
	if (!aggregate) return;
	const domainName = normalizePascalName(aggregate);
	const domainPath = path.join(getAggregatePath(contextName, domainName), 'Domain');
	const { categories } = await prompts({
		type: 'multiselect',
		name: 'categories',
		message: 'Select domain artifacts:',
		choices: Object.keys(suffixes).map((title) => ({ title, value: title }))
	});
	if (!categories) return;
	const files: ReturnType<typeof domainArtifact>[] = [];
	const names = new Set((await getDomainTypes(contextName, domainName)).map((t) => t.name));
	const paths = new Set<string>();
	for (const category of categories as Category[]) {
		const { input } = await prompts({ type: 'text', name: 'input', message: category + ' (comma separated):' });
		if (input === undefined) return;
		for (const value of input.split(',')) {
			const file = domainArtifact(category, value);
			const location = path.join(domainPath, file.layer, file.fileName + '.ts');
			if (names.has(file.name) || paths.has(location.toLowerCase()) || (await existsFile(location)))
				throw new Error('Duplicate domain type or file: ' + file.name + ' at ' + location);
			names.add(file.name);
			paths.add(location.toLowerCase());
			files.push(file);
		}
	}
	const apply = async () => {
		for (const file of files) await writeIfNotExists(path.join(domainPath, file.layer, file.fileName + '.ts'), file.content);
		await ensureDomainScaffold(
			contextName,
			domainName,
			files.map((file) => file.layer + '/' + file.fileName)
		);
	};
	return { contextName, domainName, domainPath, files, apply };
};

export default async function generateDomain(options: Parameters<typeof planDomain>[0] = {}) {
	const plan = await planDomain(options);
	if (!plan) return;
	await plan.apply();
	console.log('Domain generated: ' + plan.domainPath);
	return plan;
}
