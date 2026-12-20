import { exportArtifacts } from '../utils/coreArtifacts.js';
import path from 'node:path';
import { httpSourcePath } from '../utils/httpSources.js';
import { writeIfNotExists } from '../utils/fileUtils.js';

export async function registerDatasource(className: string, prefixUrl = ''): Promise<void> {
	const root = httpSourcePath(className);
	const created = await writeIfNotExists(
		path.join(root, 'HttpProvider.ts'),
		`import { CompositionRoot } from '@azure-net/kit';
import { ${className} } from './Datasource';

export const HttpProvider = new CompositionRoot({
	key: '${className}HttpProvider',
	register: () => ({
		${className}: () => new ${className}({ prefixUrl: ${prefixUrl ? JSON.stringify(prefixUrl) : "''"} })
	})
});
`
	);
	await exportArtifacts(root, 'HttpProvider');
	if (!created)
		console.log(
			`Existing HttpProvider preserved. Register ${className}: () => new ${className}({ prefixUrl: '' }) in the register callback of HttpProvider.`
		);
}
