import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';

export type FileChange = { file: string; original: string | null; updated: string };
export const parseSource = (file: string, content: string) => {
	const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
	if ((source as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length)
		throw new Error('Invalid TypeScript: ' + file);
	return source;
};
export const current = async (file: string) =>
	fs.readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
		if (e.code === 'ENOENT') return null;
		throw e;
	});
export const applyChanges = async (changes: FileChange[]) => {
	const verify = async ({ file, original }: FileChange) => {
		if ((await current(file)) !== original) throw new Error('File changed during generation: ' + file);
	};
	for (const change of changes) {
		if (change.file.endsWith('.ts')) parseSource(change.file, change.updated);
		await verify(change);
	}
	const written: FileChange[] = [];
	try {
		for (const change of changes) {
			await verify(change);
			if (change.original === change.updated) continue;
			if (change.original === null) await fs.mkdir(path.dirname(change.file), { recursive: true });
			await fs.writeFile(change.file, change.updated, { flag: change.original === null ? 'wx' : 'w' });
			written.push(change);
		}
	} catch (error) {
		for (const { file, original, updated } of written.reverse()) {
			try {
				if ((await current(file)) !== updated) continue;
				if (original === null) await fs.unlink(file);
				else await fs.writeFile(file, original);
			} catch {
				console.warn('Could not roll back ' + file);
			}
		}
		throw error;
	}
};
