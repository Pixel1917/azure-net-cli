import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { dependencies, sourceFiles } from '../checks/architecture.js';
import { importOrder, scriptRegions } from '../utils/importOrder.js';

function sortScript(content: string, filename: string): { content: string; warnings: string[] } {
	const source = ts.createSourceFile(filename.replace(/\.svelte$/, '.ts'), content, ts.ScriptTarget.Latest, true);
	const warnings: string[] = [];
	if ((source as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length)
		return { content, warnings: ['Invalid syntax; imports left unchanged'] };
	if (/@ts-(?:ignore|expect-error)|eslint-(?:disable|enable)|prettier-ignore/.test(content))
		return { content, warnings: ['Scoped lint/type directives require manual review; file left unchanged'] };
	if (source.statements.some(ts.isImportEqualsDeclaration))
		return { content, warnings: ['Import-equals declarations require manual review; file left unchanged'] };
	const newline = content.includes('\r\n') ? '\r\n' : '\n';
	const edits: Array<{ start: number; end: number; text: string }> = [];
	let run: ts.ImportDeclaration[] = [];
	const trailingEnd = (node: ts.Node): number => {
		let end = node.end;
		for (const comment of ts.getTrailingCommentRanges(content, node.end) ?? []) {
			if (/[\r\n]/.test(content.slice(end, comment.pos))) break;
			end = comment.end;
		}
		return end;
	};
	const flush = () => {
		if (run.length < 2) {
			run = [];
			return;
		}
		const first = run[0]!;
		const start = first.getStart(source);
		let previousEnd = start;
		const entries = run.map((node) => {
			const end = trailingEnd(node);
			const text = content.slice(previousEnd, end).trim();
			previousEnd = end;
			const entry = dependencies(node.getText(source))[0]!;
			return { text, order: importOrder(entry.source, entry.kind) };
		});
		const sorted = [...entries].sort((a, b) => a.order - b.order);
		if (sorted.some((entry, i) => entry !== entries[i])) {
			const lineStart = content.lastIndexOf('\n', start - 1) + 1;
			const indent = /^[\t ]*$/.test(content.slice(lineStart, start)) ? content.slice(lineStart, start) : '';
			const text = sorted
				.map((entry, i) => (i ? newline + (entry.order !== sorted[i - 1]!.order ? newline : '') + indent : '') + entry.text)
				.join('');
			edits.push({ start, end: previousEnd, text });
		}
		run = [];
	};
	for (const statement of source.statements) {
		if (ts.isImportDeclaration(statement)) run.push(statement);
		else flush();
	}
	flush();
	for (const edit of edits.reverse()) content = content.slice(0, edit.start) + edit.text + content.slice(edit.end);
	let previous = 0;
	for (const entry of dependencies(content, filename.replace(/\.svelte$/, '.ts'))) {
		if (entry.kind === 'dynamic' || entry.kind === 'export') continue;
		const order = importOrder(entry.source, entry.kind);
		if (order < previous) {
			warnings.push('Imports separated by executable code were not moved; remaining order needs manual review');
			break;
		}
		previous = order;
	}
	return { content, warnings };
}

export function formatImportText(content: string, filename: string): { content: string; warnings: string[] } {
	const warnings: string[] = [];
	for (const region of scriptRegions(content, filename).reverse()) {
		const result = sortScript(content.slice(region.start, region.end), filename);
		content = content.slice(0, region.start) + result.content + content.slice(region.end);
		warnings.push(...result.warnings);
	}
	return { content, warnings };
}

export default async function formatImports(options: { dryRun?: boolean } = {}): Promise<void> {
	const root = path.join(process.cwd(), 'src');
	const files = await sourceFiles(root);
	let count = 0;
	for (const file of files) {
		const original = await fs.readFile(file, 'utf8');
		const result = formatImportText(original, file);
		for (const warning of result.warnings) console.warn(`${path.relative(process.cwd(), file)}: ${warning}`);
		if (result.content === original) continue;
		console.log(`${options.dryRun ? 'Would update' : 'Updated'}: ${path.relative(process.cwd(), file)}`);
		if (!options.dryRun) {
			if ((await fs.readFile(file, 'utf8')) !== original) throw new Error(`File changed during formatting: ${file}`);
			await fs.writeFile(file, result.content);
		}
		count++;
	}
	console.log(`Import order: ${count} file(s)${options.dryRun ? ' (dry run)' : ''}.`);
}
