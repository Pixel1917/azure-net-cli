import fs from 'node:fs/promises';
import path from 'node:path';

export const safePath = async (file: string) => {
	let p = '.';
	for (const segment of file.split('/')) {
		if (!segment || segment === '..' || segment === '.' || segment.includes('\\')) throw Error('Invalid project path: ' + file);
		p = path.join(p, segment);
		const stat = await fs.lstat(p).catch((e: NodeJS.ErrnoException) => {
			if (e.code !== 'ENOENT') throw e;
		});
		if (stat && (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1))) throw Error('Refusing linked path: ' + p);
	}
	return file;
};
export async function sources(dir: string) {
	const result = new Map<string, string>();
	await safePath(dir);
	const walk = async (folder: string) => {
		for (const entry of await fs.readdir(folder, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
			if (e.code !== 'ENOENT') throw e;
			return [];
		})) {
			const file = folder + '/' + entry.name;
			if (entry.isSymbolicLink()) throw Error('Refusing linked path: ' + file);
			if (entry.isDirectory()) await walk(file);
			else if (entry.name.endsWith('.ts') && entry.isFile()) result.set(file, await fs.readFile(file, 'utf8'));
		}
	};
	await walk(dir);
	return result;
}
