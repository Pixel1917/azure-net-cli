import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { importResolver, parseSource, sourceFiles } from '../checks/architecture.js';

export interface TextEdit {
	start: number;
	length: number;
	text: string;
}

export async function domainProject() {
	const cwd = process.cwd();
	const files = await sourceFiles(path.join(cwd, 'src'));
	const original = new Map<string, string>();
	for (const file of files) original.set(file, await fs.readFile(file, 'utf8'));
	const contents = new Map(original);
	const virtual = (file: string) => (file.endsWith('.svelte') ? file + '.ts' : file);
	const actual = new Map(files.map((file) => [virtual(file), file]));
	const resolve = await importResolver();
	let version = 0;
	let options: ts.CompilerOptions = {
		target: ts.ScriptTarget.ESNext,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		allowJs: true,
		skipLibCheck: true
	};
	const config = ts.findConfigFile(cwd, ts.sys.fileExists, 'tsconfig.json');
	if (config) {
		const loaded = ts.readConfigFile(config, ts.sys.readFile);
		if (loaded.error) throw new Error(ts.flattenDiagnosticMessageText(loaded.error.messageText, '\n'));
		const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, path.dirname(config));
		const errors = parsed.errors.filter((error) => error.code !== 18003);
		if (errors.length) throw new Error(errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n'));
		options = { ...options, ...parsed.options, allowJs: true };
	}
	const readFile = (file: string): string | undefined => {
		const source = actual.get(file);
		if (!source) return ts.sys.readFile(file);
		const text = contents.get(source)!;
		return source.endsWith('.svelte') ? parseSource(text, source).text : text;
	};
	const fileExists = (file: string) => actual.has(file) || ts.sys.fileExists(file);
	const host: ts.LanguageServiceHost = {
		getCompilationSettings: () => options,
		getScriptFileNames: () => [...actual.keys()],
		getScriptVersion: () => String(version),
		getProjectVersion: () => String(version),
		getScriptSnapshot: (file) => {
			const text = readFile(file);
			return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
		},
		getCurrentDirectory: () => cwd,
		getDefaultLibFileName: (opts) => ts.getDefaultLibFilePath(opts),
		fileExists,
		readFile,
		readDirectory: ts.sys.readDirectory,
		directoryExists: ts.sys.directoryExists,
		resolveModuleNames: (names, file) =>
			names.map((name) => {
				const resolved = ts.resolveModuleName(name, file, options, { fileExists, readFile }).resolvedModule;
				if (resolved) return resolved;
				const target = resolve(actual.get(file) ?? file, name);
				if (!target) return undefined;
				const stem = target.replace(/\.[cm]?[jt]sx?$/, '');
				const candidate = [
					target,
					stem + '.ts',
					stem + '.tsx',
					stem + '.js',
					stem + '.mts',
					path.join(target, 'index.ts'),
					path.join(target, 'index.js')
				].find((file) => contents.has(file));
				return candidate
					? {
							resolvedFileName: virtual(candidate),
							extension: candidate.endsWith('.tsx') ? ts.Extension.Tsx : candidate.endsWith('.js') ? ts.Extension.Js : ts.Extension.Ts
						}
					: undefined;
			})
	};
	const service = ts.createLanguageService(host);
	const apply = (file: string, edits: TextEdit[]) => {
		let text = contents.get(file);
		if (text === undefined) throw new Error(`Refusing to edit a file outside src: ${file}`);
		let previous = text.length + 1;
		for (const edit of [...edits].sort((a, b) => b.start - a.start || b.length - a.length)) {
			if (edit.start + edit.length > previous) throw new Error(`Overlapping edits in ${file}`);
			text = text.slice(0, edit.start) + edit.text + text.slice(edit.start + edit.length);
			previous = edit.start;
		}
		contents.set(file, text);
		version++;
	};
	return { service, contents, original, actual, virtual, apply };
}
