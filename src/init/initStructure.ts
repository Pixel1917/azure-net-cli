import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveConfig } from '../config/resolveConfig.js';
import {
	ensureContextStructure,
	ensurePresentationStructure,
	getApplicationCorePath,
	getBootstrapPath,
	SHARED_CONTEXT
} from '../utils/architecture.js';
import initAliases from './initAliases.js';

/** Add missing directories without replacing files or removing existing boundaries. */
export default async function initStructure(): Promise<void> {
	const config = await resolveConfig();
	await ensureContextStructure(SHARED_CONTEXT);
	for (const boundary of config.appBoundaries) await ensurePresentationStructure(boundary);
	for (const dir of ['Http', 'Cookies', 'Validation', 'Configuration', 'Services'])
		await fs.mkdir(path.join(getApplicationCorePath(), dir), { recursive: true });
	await fs.mkdir(getBootstrapPath(), { recursive: true });
	await initAliases();
	console.log('Folders updated. Existing files were preserved.');
}
