import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getBootstrapPath } from '../utils/architecture.js';
import { writeIfNotExists } from '../utils/fileUtils.js';

export interface BootstrapOptions {
	translations?: boolean;
	errorHandler?: boolean;
}

export default async function createBootstrap(options: BootstrapOptions = {}): Promise<void> {
	const imports = [
		"import { AzureNetKitApp } from '@azure-net/kit';",
		"import { beforeNavigate } from '$app/navigation';",
		"import { ClientMiddlewares, ServerMiddlewares } from './Pipelines/Managers';",
		...(options.errorHandler ? ["import { ErrorHandler } from '#bootstrap/Handlers';"] : []),
		...(options.translations ? ["import { TranslationManager } from '#bootstrap/Localization';"] : [])
	];
	const statements = [
		'export const app = new AzureNetKitApp();',
		...(options.translations ? ['app.useTranslations(TranslationManager);'] : []),
		...(options.errorHandler ? ['app.useServerError(ErrorHandler);'] : [])
	];
	const root = getBootstrapPath();
	const created = await writeIfNotExists(
		path.join(root, 'index.ts'),
		`${imports.join('\n')}

${statements.join('\n')}

app.useServer(async ({ event, resolve }) => {
	await ServerMiddlewares.execute();
	return resolve(event);
});

app.useClient(() => {
	beforeNavigate((navigation) => ClientMiddlewares.execute(navigation));
});
`
	);
	if (!created && !(await readFile(path.join(root, 'index.ts'), 'utf8')).includes("from './Pipelines/Managers'")) return;
	await writeIfNotExists(
		path.join(root, 'Pipelines/Managers.ts'),
		`import { ClientMiddlewareManager } from '@azure-net/kit/client';
import { ServerMiddlewareManager } from '@azure-net/kit/server';

export const ClientMiddlewares = new ClientMiddlewareManager([]);
export const ServerMiddlewares = new ServerMiddlewareManager([]);
`
	);
}
