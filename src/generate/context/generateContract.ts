import path from 'node:path';
import prompts from 'prompts';
import { getContextPath, normalizePascalName, SHARED_CONTEXT, selectContext } from '../../utils/architecture.js';
import { writeIfNotExists, appendBarrelExports } from '../../utils/fileUtils.js';
import { domainArtifact } from '../domain/DomainNames.js';

export const generateContract = async (input?: string, options: { context?: string } = {}) => {
	const context = options.context ?? (await selectContext({ message: 'Contract owner:' }));
	if (!context) return;
	const owner = normalizePascalName(context);
	if (owner === SHARED_CONTEXT) throw new Error('Choose a non-shared contract owner.');
	const raw = input ?? (await prompts({ type: 'text', name: 'name', message: 'Contract name:' })).name;
	if (!raw) return;
	const file = domainArtifact('Ports', raw);
	const root = path.join(getContextPath(SHARED_CONTEXT), 'Contracts', owner);
	await writeIfNotExists(path.join(root, file.fileName + '.ts'), file.content);
	await appendBarrelExports(path.join(root, 'index.ts'), ['./' + file.fileName]);
};
