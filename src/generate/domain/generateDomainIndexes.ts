import { discoverContexts } from '../../utils/architecture.js';
import { domainRoots, updateDomainIndexes } from '../../utils/domainFiles.js';

export default async function generateDomainIndexes(): Promise<void> {
	let count = 0;
	for (const context of await discoverContexts()) {
		for (const root of await domainRoots(context)) count += await updateDomainIndexes(root);
	}
	console.log(`Domain indexes updated: ${count} directories. Existing exports preserved.`);
}
