import { resolveConfigFile as findPrettierConfig } from 'prettier';
import generateRoutes from '../generate/routes/generateRoutes.js';
import { validateConfig } from '../config/validateConfig.js';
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

export const installGitHooks = async (): Promise<void> => addGitHooks();

export interface FreshInstallOptions {
	packageManager?: 'npm' | 'pnpm' | 'yarn' | 'bun';
	appBoundaries?: string[];
	http?: { name: string; prefixUrl?: string; customResponse?: boolean };
	validation?: { name: string; messages?: 'en' | 'ru' | 'i18n' };
	translations?: { locales: string[]; defaultLocale: string };
	cookies?: boolean;
	errorHandler?: boolean;
	router?: boolean;
}
export const installFresh = async (options: FreshInstallOptions = {}): Promise<void> => {
	const { appBoundaries, http, validation, translations, cookies, errorHandler, router } = options;
	validateConfig({ appBoundaries, packageManager: options.packageManager });
	if (
		translations &&
		(!translations.locales.includes(translations.defaultLocale) ||
			translations.locales.some((locale) => !/^[A-Za-z]+(?:-[A-Za-z0-9]+)*$/.test(locale)))
	)
		throw new Error('Invalid locales');
	const plan = await prepareProject();
	await setup(plan, appBoundaries, options.packageManager);
	if (cookies) await createCookieInstance();
	if (http) await createDatasource(http);
	if (validation) await createValidator(validation);
	if (errorHandler) await createErrorHandler();
	if (translations) await createTranslationManager(translations);
	await finish({ errorHandler, translations: !!translations });
	if (router) await generateRoutes();
};
const setup = async (
	plan: Awaited<ReturnType<typeof prepareProject>>,
	boundaries?: string[],
	manager?: FreshInstallOptions['packageManager']
) => {
	await plan.apply();
	await initializeConfig(process.cwd(), boundaries, manager);
	await initStructure();
};
const finish = async (options: { errorHandler?: boolean; translations: boolean }) => {
	await createBootstrap(options);
	await installRuntime();
};

export default async function promptInstall(options: { yes?: boolean; dryRun?: boolean } = {}): Promise<void> {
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
	await setup(plan);

	await optional('Create cookie instance?', createCookieInstance);
	await optional('Create datasource (with optional response and HttpProvider)?', createDatasource);
	await optional('Create base validator?', createValidator);
	const errorHandler = await optional('Create error handler?', createErrorHandler);
	const translations = await optional('Create translation manager (i18n)?', createTranslationManager);
	await finish({ errorHandler, translations });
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
