import path from 'node:path';
import prompts from 'prompts';
import { ensureContextStructure, getContextPath, normalizePascalName, SHARED_CONTEXT } from '../../utils/architecture.js';
import { writeIfNotExists } from '../../utils/fileUtils.js';

export const generateContext = async (input?: string) => {
	const raw = input ?? (await prompts({ type: 'text', name: 'name', message: 'Context name:' })).name;
	if (!raw) return;
	const context = normalizePascalName(raw);
	await ensureContextStructure(context);
	if (context === SHARED_CONTEXT) return;
	await writeIfNotExists(
		path.join(getContextPath(context), 'Composition.ts'),
		`import { CompositionRoot } from '@azure-net/kit';

export const ${context}Context = new CompositionRoot({
	register: () => ({})
});
`
	);
};
