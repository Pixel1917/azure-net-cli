import path from 'node:path';
import prompts from 'prompts';
import { getBootstrapPath, normalizePascalName } from '../utils/architecture.js';
import { writeIfNotExists, updateIndexTs, appendBarrelExports } from '../utils/fileUtils.js';

export default async function createMiddleware(): Promise<void> {
	const { name } = await prompts({ type: 'text', name: 'name', message: 'Middleware name:', initial: 'Example' });
	if (name === undefined) return;
	const normalized = normalizePascalName(String(name));
	const root = path.join(getBootstrapPath(), 'Pipelines/Middlewares', normalized);
	for (const side of ['Client', 'Server']) {
		await writeIfNotExists(
			path.join(root, `${side}.ts`),
			`import type { I${side}Middleware, ${side}MiddlewareContext } from '@azure-net/kit/${side.toLowerCase()}';

export class ${side}${normalized}Middleware implements I${side}Middleware {
	execute({ next }: ${side}MiddlewareContext): ${side === 'Client' ? 'undefined' : 'void'} {
		return next();
	}
}
`
		);
	}
	await updateIndexTs(root);
	await appendBarrelExports(path.join(root, '../index.ts'), [`./${normalized}`]);
	console.log(`In src/bootstrap/Pipelines/Managers.ts import the classes from './Middlewares/${normalized}' and register them:
export const ClientMiddlewares = new ClientMiddlewareManager([Client${normalized}Middleware]);
export const ServerMiddlewares = new ServerMiddlewareManager([Server${normalized}Middleware]);`);
}
