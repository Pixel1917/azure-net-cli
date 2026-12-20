import fs from 'node:fs/promises';
import path from 'node:path';

type Page = { path: string; id: string };
export type Group = { file: string; path: string; pages: Page[]; children: Group[] };
const groupSegment = (value: string) => /^\(.+\)$/.test(value);
const folderName = (value: string) =>
	value
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.split(' ')
		.filter(Boolean)
		.map((part) => part[0]!.toUpperCase() + part.slice(1))
		.join('') || 'Root';

export const isPage = (file: string) => /^\+page(?:@.*)?\.svelte$/.test(file);
export const routeTree = (paths: string[][]): Group => {
	const global: Group = { file: 'Routes.ts', path: '/', pages: [], children: [] };
	const groups = new Map<string, Group>();
	const files = new Set<string>();
	const urls = new Set<string>();
	const add = (segments: string[]) => {
		const url = '/' + segments.filter((s) => !groupSegment(s)).join('/');
		if (/[?#\\]/.test(url)) throw new Error('Invalid public path: ' + url + '. Use SvelteKit character escapes.');
		if (urls.has(url)) throw new Error('Duplicate public page path ' + url + '. Resolve overlapping route groups before generating.');
		urls.add(url);
		const first = segments[0];
		let owner = global;
		if (first && groupSegment(first)) {
			let group = groups.get(first);
			if (!group) {
				const file = folderName(first) + '/Routes.ts';
				if (files.has(file.toLowerCase())) throw new Error('Group output name collision: ' + file);
				files.add(file.toLowerCase());
				group = { file, path: '/', pages: [], children: [] };
				groups.set(first, group);
				global.children.push(group);
			}
			owner = group;
		}
		owner.pages.push({ path: url, id: '/' + segments.join('/') });
	};
	for (const segments of paths) add(segments);
	return global;
};
export const collect = async (root: string, pending?: string[]): Promise<Group> => {
	const paths: string[][] = [];
	const walk = async (segments: string[]): Promise<void> => {
		const entries = await fs.readdir(path.join(root, ...segments), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
			if (pending && !segments.length && error.code === 'ENOENT') return [];
			throw error;
		});
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			if (entry.isFile() && isPage(entry.name)) paths.push(segments);
			if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') await walk([...segments, entry.name]);
		}
	};
	await walk([]);
	if (pending) paths.push(pending);
	return routeTree(paths);
};
