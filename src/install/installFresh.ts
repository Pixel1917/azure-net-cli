import { resolveConfigFile as findPrettierConfig } from 'prettier';
import prompts from 'prompts';
import { initializeConfig } from '../config/updateConfig.js';
import prettierConfig from '../plugins/prettierConfig.js';
import { addGitHooks } from '../git/hooks.js';
import { prepareProject } from './prepareProject.js';
import { installRuntime } from './runtime.js';
import initStructure from '../init/initStructure.js';
import {
	createValidator,
	createDatasource,
	createBootstrap,
	createTranslationManager,
	createCookieInstance,
	createErrorHandler
} from '../scaffolds/index.js';

const runOptionalStep = async (message: string, action: () => Promise<void>): Promise<boolean> => {
	const { confirmed } = await prompts({ type: 'confirm', name: 'confirmed', message, initial: true });
	if (!confirmed) return false;
	try {
		await action();
	} catch (error) {
		throw new Error(`Step failed: ${message}`, { cause: error });
	}
	if (process.exitCode) throw new Error(`Step failed: ${message}`);
	return true;
};

export default async function installFresh(options: { yes?: boolean; dryRun?: boolean } = {}): Promise<void> {
	const plan = await prepareProject();
	if (options.dryRun) {
		console.log(
			'Preview: ' +
				(plan.files.length ? 'configure SSR and async compilation: ' + plan.files.join(', ') : 'compiler and SSR already configured')
		);
		console.log('Package imports, ApplicationCore, SharedKernel, Presentation: ' + plan.config.appBoundaries.join(', '));
		console.log(
			'Create missing config, src/bootstrap/index.ts, src/hooks.server.ts, src/hooks.client.ts, src/hooks.ts and src/routes/+layout.svelte. Existing runtime files are preserved.'
		);
		return;
	}
	const optional = options.yes ? async () => false : runOptionalStep;
	await plan.apply();
	await initializeConfig();
	await initStructure();

	await optional('Create cookie instance?', createCookieInstance);
	await optional('Create datasource (with optional response and HttpProvider)?', createDatasource);
	await optional('Create base validator?', createValidator);
	const errorHandler = await optional('Create error handler?', createErrorHandler);
	const translations = await optional('Create translation manager (i18n)?', createTranslationManager);
	await createBootstrap({ errorHandler, translations });
	await installRuntime();
	if (!options.yes && !(await findPrettierConfig(process.cwd() + '/package.json')))
		await optional('Create Prettier configuration (no packages installed)?', prettierConfig);
	await optional('Install git pre-commit checks?', addGitHooks);
	console.log('install fresh completed');
	console.log(`
Next steps:
1. If HttpProvider was created, set prefixUrl in src/app/ApplicationCore/Http/<DatasourceName>/HttpProvider.ts to your API URL.
2. If translations were created, fill the empty dictionaries in src/bootstrap/Localization/Locales/<Locale>/index.ts.
3. Review src/bootstrap/index.ts. Existing Bootstrap files were preserved; follow the wiring instructions above if needed.
4. From the project root, run: azure-net check project
`);
}
