import { assertArtifactName, existsFile } from './coreArtifacts.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import prompts from 'prompts';
import { getApplicationCorePath, normalizePascalName } from './architecture.js';

export const datasourceName = (value: string): string => {
	const name = normalizePascalName(value);
	return name.endsWith('Datasource') ? name : `${name}Datasource`;
};
export const httpSourcePath = (name: string): string => path.join(getApplicationCorePath(), 'Http', datasourceName(name));
export const httpSourceImport = (name: string): string => `#applicationCore/Http/${datasourceName(name)}`;

export async function discoverHttpSources(readyOnly = false): Promise<string[]> {
	try {
		const names = (await fs.readdir(path.join(getApplicationCorePath(), 'Http'), { withFileTypes: true }))
			.filter((entry) => entry.isDirectory() && /^[A-Z][A-Za-z0-9]*Datasource$/.test(entry.name))
			.map((entry) => entry.name)
			.sort();
		if (!readyOnly) return names;
		const ready = await Promise.all(names.map((name) => existsFile(path.join(httpSourcePath(name), 'Datasource.ts'))));
		return names.filter((_, i) => ready[i]);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
		throw error;
	}
}

export async function selectHttpSource(): Promise<string | undefined> {
	const names = await discoverHttpSources();
	if (names.length) {
		const { source } = await prompts({
			type: 'select',
			name: 'source',
			message: 'HTTP source:',
			choices: [...names.map((name) => ({ title: name, value: name })), { title: 'New HTTP source', value: '__new__' }]
		});
		if (!source) return undefined;
		if (source !== '__new__') return datasourceName(source);
	}
	const { name } = await prompts({ type: 'text', name: 'name', message: 'Datasource name:', initial: 'ApiDatasource' });
	if (name === undefined) return;
	const result = datasourceName(String(name));
	assertArtifactName(result, ['HttpDatasource', 'Datasource']);
	return result;
}
