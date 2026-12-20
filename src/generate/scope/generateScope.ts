import path from 'node:path';
import {
	getPresentationPath,
	getPresentationImportPath,
	normalizePascalName,
	selectScope,
	selectWorkspace
} from '../../utils/architecture.js';
import { current, applyChanges } from '../../utils/fileChanges.js';

export type ScopeOptions = { boundary?: string; scope?: string };
export const scopePath = async ({ boundary, scope }: ScopeOptions) => {
	const workspace = boundary
		? { name: normalizePascalName(boundary), path: getPresentationPath(boundary), alias: getPresentationImportPath(boundary) }
		: await selectWorkspace(false);
	if (!workspace) return;
	const name = scope ? normalizePascalName(scope) : await selectScope(workspace, false);
	if (name) return path.join(workspace.path, 'Scopes', name);
};
export default async function generateScope(options: ScopeOptions) {
	const root = await scopePath(options);
	if (!root) return;
	const file = path.join(root, 'index.ts');
	if ((await current(file)) !== null) return;
	await applyChanges([{ file, original: null, updated: 'export {};\n' }]);
	console.log('Created scope: ' + root);
}
