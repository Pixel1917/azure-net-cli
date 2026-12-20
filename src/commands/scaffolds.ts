import type { Command } from 'commander';
import { handler } from './handler.js';

export const registerScaffolds = (program: Command) => {
	const core = program.command('core').description('Generate src/app/ApplicationCore artifacts');
	for (const [name, load] of Object.entries({
		validator: () => import('../scaffolds/createValidator.js'),
		'validator-rule': () => import('../scaffolds/createValidatorRule.js'),
		response: () => import('../scaffolds/createResponse.js'),
		datasource: () => import('../scaffolds/createDatasource.js'),
		'cookie-instance': () => import('../scaffolds/createCookieInstance.js')
	}))
		core.command(name).action(handler(load));
	const bootstrap = program.command('bootstrap').description('Generate src/bootstrap artifacts');
	for (const [name, load] of Object.entries({
		translations: () => import('../scaffolds/createTranslationManager.js'),
		middleware: () => import('../scaffolds/createMiddleware.js'),
		'error-handler': () => import('../scaffolds/createErrorHandler.js')
	}))
		bootstrap.command(name).action(handler(load));
};
