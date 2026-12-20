import { exportArtifacts } from '../utils/coreArtifacts.js';
import path from 'node:path';
import { getApplicationCorePath } from '../utils/architecture.js';
import { writeIfNotExists } from '../utils/fileUtils.js';

export default async function createCookieInstance(): Promise<void> {
	const root = path.join(getApplicationCorePath(), 'Cookies');
	await writeIfNotExists(
		path.join(root, 'Instance.ts'),
		`import { UniversalCookie } from '@azure-net/kit/infra';

export const CookieInstance = UniversalCookie.createInstance({ path: '/', httpOnly: false });
`
	);
	await exportArtifacts(root, 'Instance');
}
