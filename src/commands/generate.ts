import { registerSmart } from './smart.js';
import type { Command } from 'commander';
import { handler } from './handler.js';

export const registerGenerate = (program: Command) => {
	const generate = program.command('generate').description('Generate aggregate and presentation code');
	registerSmart(program, generate);
	generate
		.command('domain-indexes')
		.description('Update domain barrel files in every context')
		.action(handler(() => import('../generate/domain/generateDomainIndexes.js')));
	generate
		.command('composition')
		.option('--context <name>')
		.option('--all', 'Register all supported services')
		.action(async (options) => (await import('../generate/composition/generateComposition.js')).default(options));
	generate
		.command('repository [name]')
		.option('--context <name>')
		.option('--aggregate <name>')
		.option('--datasource <name>')
		.option('--methods <json>')
		.option('--use-cases')
		.option('--no-use-cases')
		.action(async (repository, options) => {
			await (await import('../generate/repository/generateRepository.js')).default({ ...options, repository });
		});
	generate
		.command('use-cases [repository]')
		.option('--context <name>')
		.option('--aggregate <name>')
		.action(async (repository, options) => (await import('../generate/useCases/generateUseCases.js')).default({ ...options, repository }));
	generate
		.command('repository-method [name]')
		.option('--context <name>')
		.option('--aggregate <name>')
		.option('--repository <name>')
		.option('--http <method>')
		.option('--route <path>')
		.option('--params <json>')
		.option('--response <type>')
		.option('--response-format <format>')
		.option('--query <type>')
		.option('--body <type>')
		.action(async (name, options) => {
			const method = name
				? { ...options, name, httpMethod: options.http?.toLowerCase(), params: options.params ? JSON.parse(options.params) : undefined }
				: undefined;
			await (await import('../generate/repository/generateRepositoryMethod.js')).default({ ...options, method });
		});
	generate
		.command('scope [scope]')
		.option('--boundary <name>')
		.action(async (scope, options) => (await import('../generate/scope/generateScope.js')).default({ ...options, scope }));
	generate
		.command('validator [command]')
		.option('--context <name>')
		.option('--aggregate <name>')
		.option('--boundary <name>')
		.option('--scope <name>')
		.action(async (command, options) => (await import('../generate/validator/generateValidator.js')).default({ ...options, command }));
	for (const add of [false, true]) {
		const cmd = generate
			.command(add ? 'presenter-method [method]' : 'presenter [name]')
			.option('--context <name>')
			.option('--aggregate <name>')
			.option('--use-cases <name>')
			.option('--boundary <name>')
			.option('--scope <name>')
			.option('--mode <mode>', 'actions (default), direct or default')
			.option('--validators')
			.option('--no-validators');
		if (add) cmd.option('--presenter <name>').option('--all', 'Add all missing methods');
		cmd.action(async (name, opts) => {
			const interactive = !name && !Object.keys(opts).length;
			const useCases = opts.useCases ?? opts.aggregate;
			await (
				await import('../generate/presenter/generatePresenter.js')
			).default({
				contextName: opts.context,
				aggregateName: opts.aggregate,
				useCasesName: useCases,
				presenterName: (add ? opts.presenter : name) ?? useCases?.replace(/UseCases$/, ''),
				scope: opts.scope,
				boundary: opts.boundary,
				add,
				all: opts.all,
				method: add ? name : undefined,
				mode: opts.mode ?? (interactive ? undefined : 'actions'),
				validators: opts.validators ?? (interactive ? undefined : false)
			});
		});
	}
	generate
		.command('page [name]')
		.description('Create a page component, +page.svelte and Router entry')
		.option('--boundary <name>')
		.option('--route <path>')
		.action(async (name, options) => (await import('../generate/ui/generatePage.js')).default({ ...options, name }));
	const component = generate
		.command('component')
		.description('Generate a Core, Page, Scopes or Composite component')
		.option('--boundary <name>');
	component.action(async (options) => (await import('../generate/ui/generateComponent.js')).default(undefined, options));
	for (const kind of ['core', 'page', 'scopes', 'composition'] as const) {
		const command = component.command(kind + ' [name]');
		if (kind === 'scopes') command.option('--scope <name>');
		if (kind === 'composition') command.alias('composite');
		command.action(async (name, options) => {
			await (await import('../generate/ui/generateComponent.js')).default(kind, { ...options, name, boundary: component.opts().boundary });
		});
	}
	for (const [name, load] of Object.entries({
		domain: () => import('../generate/domain/generateDomain.js'),
		store: () => import('../generate/module/generateStore.js'),
		'types-json': () => import('../generate/module/generateTypesJson.js'),
		'validator-from-type': () => import('../generate/validator/updateValidator.js'),

		routes: () => import('../generate/routes/generateRoutes.js')
	}))
		generate.command(name).action(handler(load));
	generate
		.command('context [name]')
		.description('Create a context and its CompositionRoot')
		.action(async (name) => (await import('../generate/context/generateContext.js')).generateContext(name));
	generate
		.command('aggregate [name]')
		.option('--context <name>')
		.description('Create an empty aggregate structure')
		.action(async (name, options) => (await import('../generate/aggregate/generateAggregate.js')).generateAggregate(name, options));
	generate
		.command('contract [name]')
		.option('--context <name>')
		.description('Create a SharedKernel contract for a context')
		.action(async (name, options) => (await import('../generate/context/generateContract.js')).generateContract(name, options));
	generate
		.command('feature')
		.description('Generate a feature interactively, from a spec or flags')
		.option('--crud', 'Generate collection, resource, create, update and destroy')
		.option('--spec <file>', 'JSON feature description')
		.option('--context <name>')
		.option('--aggregate <name>')
		.option('--name <name>')
		.option('--route <path>')
		.option('--datasource <name>')
		.option('--boundary <name>')
		.option('--scope <name>')
		.option('--methods <json>', 'JSON array of method descriptions')
		.option('--id-type <type>', 'string or number')
		.option('--auto-compose', 'Update Composition.ts without an interactive confirmation')
		.option('--no-composition', 'Print manual wiring instructions instead')
		.option('--no-presenter', 'Generate domain/application/infrastructure only')
		.option('--mode <mode>', 'Presenter: actions (default), direct or default')
		.option('--validators', 'Generate presenter command validators')
		.action(async (options, command: Command) => {
			const explicit = Object.fromEntries(Object.entries(options).filter(([key]) => command.getOptionValueSource(key) === 'cli'));
			if (explicit.autoCompose && explicit.composition === false) throw new Error('Choose either --auto-compose or --no-composition.');
			if (explicit.autoCompose) explicit.composition = true;
			delete explicit.autoCompose;
			if (!Object.keys(explicit).length || (explicit.crud && !explicit.aggregate && !explicit.spec)) {
				return (await import('../generate/feature/interactiveFeature.js')).default(explicit);
			}
			await (await import('../generate/feature/generateFeature.js')).generateFeature(explicit);
		});
};
