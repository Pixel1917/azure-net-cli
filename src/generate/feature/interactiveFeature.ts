import { prepareComposition } from '../composition/CompositionEditor.js';
import prompts from 'prompts';
import { planDomain } from '../domain/generateDomain.js';
import { selectContext, selectAggregate } from '../../utils/architecture.js';
import { generateFeature, type FeatureOptions } from './generateFeature.js';
import generateRepository from '../repository/generateRepository.js';
import generatePresenter from '../presenter/generatePresenter.js';
import { selectMode } from '../presenter/PresenterTemplates.js';

export default async function interactiveFeature(options: FeatureOptions = {}): Promise<void> {
	const context = options.context ?? (await selectContext());
	if (!context) return;
	const aggregate = options.aggregate ?? (await selectAggregate(context));
	if (!aggregate) return;
	const crud =
		options.crud ??
		(
			await prompts({
				type: 'select',
				name: 'crud',
				message: 'Generation mode:',
				choices: [
					{ title: 'CRUD', value: true },
					{ title: 'Custom', value: false }
				]
			})
		).crud;
	if (crud === undefined) return;
	if (crud) {
		const name = options.name ?? aggregate;
		const route =
			options.route ??
			(await prompts({ type: 'text', name: 'route', message: 'Base request path:', initial: '/' + name[0]!.toLowerCase() + name.slice(1) }))
				.route;
		if (!route) return;
		const idType =
			options.idType ??
			(
				await prompts({
					type: 'select',
					name: 'idType',
					message: 'Identifier type:',
					choices: ['string', 'number'].map((value) => ({ title: value, value }))
				})
			).idType;
		if (!idType) return;
		const validators =
			options.presenter === false || options.composition === false
				? false
				: (options.validators ??
					(await prompts({ type: 'confirm', name: 'validators', message: 'Generate command validators?', initial: false })).validators);
		if (validators === undefined) return;
		const mode = options.mode ?? (options.presenter === false || options.composition === false ? 'actions' : await selectMode());
		if (!mode) return;
		return generateFeature({ ...options, mode, context, aggregate, route, idType, validators, crud: true });
	}
	const domainResult = await planDomain({ contextName: context, aggregateName: aggregate });
	if (!domainResult) return;
	const repositoryResult = await generateRepository({
		context: domainResult.contextName,
		aggregate: domainResult.domainName,
		domainPlan: domainResult,
		useCases: true
	});

	if (!repositoryResult) {
		process.exitCode = 1;
		return;
	}

	if (!repositoryResult.useCasesCreated) {
		process.exitCode = 1;
		return;
	}
	if (
		!(await prepareComposition({
			context: repositoryResult.contextName,
			aggregate: repositoryResult.domainName,
			repository: repositoryResult.repositoryName,
			datasource: repositoryResult.datasourceName
		}))
	)
		return;

	if (options.presenter === false) return;
	await generatePresenter({
		mode: options.mode,
		validators: options.validators,
		boundary: options.boundary,
		scope: options.scope,
		contextName: repositoryResult.contextName,
		aggregateName: repositoryResult.domainName,
		useCasesName: repositoryResult.useCasesName
	});
}
