import fs from 'node:fs/promises';
import path from 'node:path';
import type ts from 'typescript';
import { dependencies, importResolver, parseSource, type Issue } from '../architecture.js';
import { buildGraph } from './ModuleGraph.js';

export type Rule = (project: ProjectAnalysis) => Issue[];
const ignored = new Set(['.backup', 'node_modules', '.git', '.svelte-kit', 'dist', '.DS_Store', '.gitkeep', '.gitignore']);
export const technical = (file: string) => /\.(?:test|spec|stories|d)(?:\.svelte)?\.[jt]sx?$|\.stories\.svelte$/.test(file);
export const issueAt = (node: ts.Node, message: string): Issue => {
	const source = node.getSourceFile();
	const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
	return { file: source.fileName, line: line + 1, column: character + 1, message };
};
export class ProjectAnalysis {
	readonly root = path.resolve('src');
	readonly svelte = new Map<string, string>();
	readonly files = new Set<string>();
	readonly dirs = new Set<string>();
	readonly sources = new Map<string, ts.SourceFile>();
	readonly imports = new Map<string, ReturnType<typeof dependencies>>();
	private graphCache?: ReturnType<typeof buildGraph>;
	get graph() {
		return (this.graphCache ??= buildGraph(this));
	}
	private constructor(
		readonly configs: Map<string, string>,
		readonly resolve: Awaited<ReturnType<typeof importResolver>>
	) {}
	static async load(structureOnly = false) {
		const configs = new Map<string, string>();
		const project = new ProjectAnalysis(configs, structureOnly ? () => null : await importResolver(configs));
		const walk = async (dir: string): Promise<void> => {
			project.dirs.add(dir);
			const entries = await fs.readdir(dir, { withFileTypes: true });
			await Promise.all(
				entries.map(async (e) => {
					if (ignored.has(e.name)) return;
					const file = path.join(dir, e.name);
					if (e.isDirectory()) await walk(file);
					else if (e.isFile()) project.files.add(file);
				})
			);
		};
		await walk(project.root);
		if (!structureOnly) {
			const files = [...project.files].filter((f) => /\.(?:[cm]?[jt]sx?|svelte)$/.test(f)).sort();
			for (let i = 0; i < files.length; i += 48) {
				const batch = files.slice(i, i + 48);
				const text = await Promise.all(batch.map((file) => fs.readFile(file, 'utf8')));
				batch.forEach((file, n) => {
					const content = text[n]!;
					if (file.endsWith('.svelte')) project.svelte.set(file, content);
					const source = parseSource(content, file);
					project.sources.set(file, source);
					project.imports.set(file, dependencies(content, file, source));
				});
			}
		}
		return project;
	}
	moduleFile = (file: string, specifier: string) => {
		const target = this.resolve(file, specifier);
		if (!target) return;
		if (this.sources.has(target)) return target;
		const stem = target.replace(/\.[cm]?[jt]sx?$/, '');
		for (const ext of ['.ts', '.js', '.tsx', '.jsx', '.mts', '.cts', '.mjs', '.cjs']) {
			if (this.sources.has(stem + ext)) return stem + ext;
		}
		for (const ext of ['.ts', '.js']) {
			const index = path.join(target, 'index' + ext);
			if (this.sources.has(index)) return index;
		}
		return undefined;
	};
}
