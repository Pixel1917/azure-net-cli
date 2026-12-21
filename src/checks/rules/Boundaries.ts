import path from 'node:path';
import ts from 'typescript';
import { type Issue } from '../architecture.js';
import type { Rule, ProjectAnalysis } from '../core/ProjectAnalysis.js';

const layer = (parts: string[]) =>
	parts[1] === 'SharedKernel' ? 'Domain' : /^Composition(?:\.[cm]?[jt]s)?$/.test(parts[2] ?? '') ? 'Composition' : parts[3];
const violation = (source: string[], target: string[]) => {
	const [from, owner] = source;
	const [to, other] = target;
	if (to === '..' && other === 'bootstrap') {
		if (
			from === '..' &&
			(owner === 'bootstrap' || owner === 'routes' || (source.length === 2 && /^hooks(?:\.(?:server|client))?\.[jt]s$/.test(owner ?? '')))
		)
			return;
		return 'bootstrap can only be imported by src/routes, src/hooks files or src/bootstrap';
	}
	if (from === 'ApplicationCore' && (to === 'Contexts' || to === 'Presentation'))
		return 'ApplicationCore cannot import Contexts or Presentation';
	if (from === 'Contexts') {
		if (to === 'Presentation') return 'Contexts cannot import Presentation';
		if (to !== 'Contexts') return;
		if (!other || other === 'index.ts')
			return 'Contexts cannot import the global Contexts barrel; import their own context or SharedKernel';
		if (owner !== other && other !== 'SharedKernel')
			return 'Context "' + owner + '" cannot import context "' + other + '"; only SharedKernel is shared';
		const a = layer(source),
			b = layer(target);
		if (a && b && a !== b && a !== 'Composition' && ['Composition', 'Application', 'Infrastructure'].includes(b))
			return a + ' cannot import ' + b;
	}
	if (from !== 'Presentation') return;
	if (to === 'Presentation') {
		if (!other || other === 'index.ts') return 'Do not import the global Presentation barrel';
		if (source.length > 2 && owner !== other && other !== 'Shared')
			return 'Presentation workspace "' + owner + '" cannot import workspace "' + other + '"';
	}
	if (to === 'Contexts') {
		const targetLayer = layer(target);
		if (targetLayer === 'Infrastructure') return 'Presentation cannot import Infrastructure; use a domain contract or UseCases';
		if (targetLayer === 'Application' && source[2] === 'Ui') return 'UI cannot import Application; use a presenter';
		if (targetLayer === 'Composition' && !(source[2] === 'Scopes' && source.length === 5 && source[4] === 'index.ts'))
			return 'Import Composition only in a scope index.ts';
	}
};

const publicTargets = (project: ProjectAnalysis, file: string, names: Set<string> | undefined, seen: Set<string>): string[] => {
	const module = project.sources.get(file);
	if (!module || seen.has(file)) return [];
	seen.add(file);
	const targets: string[] = [];
	for (const node of module.statements) {
		if (!ts.isExportDeclaration(node)) continue;
		const clause = node.exportClause;
		const elements =
			clause && ts.isNamedExports(clause) ? clause.elements.filter((item) => !names || names.has(item.name.text)) : undefined;
		if (elements && !elements.length) continue;
		if (!node.moduleSpecifier) {
			for (const item of elements ?? []) {
				const { lookup, key } = project.graph;
				const id = lookup(key(file, (item.propertyName ?? item.name).text));
				if (id && path.isAbsolute(id)) targets.push(id.slice(0, id.lastIndexOf('#')));
			}
			continue;
		}
		if (!ts.isStringLiteral(node.moduleSpecifier)) continue;
		const dep = node.moduleSpecifier.text;
		const target = project.moduleFile(file, dep) ?? project.resolve(file, dep);
		if (!target) continue;
		const next = elements ? new Set(elements.map((e) => (e.propertyName ?? e.name).text)) : clause ? undefined : names;
		targets.push(target, ...publicTargets(project, target, next, new Set(seen)));
	}
	return targets;
};

export const boundaries: Rule = (project) => {
	const issues: Issue[] = [];
	for (const [file, entries] of project.imports) {
		const source = project.location(file);
		const module = project.sources.get(file)!;
		const selected = new Map<string, Set<string>>();
		for (const stmt of module.statements) {
			if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
			const bindings = stmt.importClause?.namedBindings;
			if (!bindings || !ts.isNamedImports(bindings) || stmt.importClause?.name) continue;
			const names = selected.get(stmt.moduleSpecifier.text) ?? new Set<string>();
			for (const e of bindings.elements) names.add((e.propertyName ?? e.name).text);
			selected.set(stmt.moduleSpecifier.text, names);
		}
		for (const entry of entries) {
			const target = project.resolve(file, entry.source);
			if (!target) continue;
			let message = violation(source, project.location(target));
			if (!message && ['ApplicationCore', 'Contexts', 'Presentation'].includes(source[0] ?? '')) {
				const resolved = project.moduleFile(file, entry.source);
				if (resolved)
					for (const origin of publicTargets(
						project,
						resolved,
						entry.kind === 'dynamic' ? undefined : selected.get(entry.source),
						new Set()
					)) {
						message = violation(source, project.location(origin));
						if (message) break;
					}
			}
			if (message) issues.push({ file, line: entry.line, message: message + ' (' + entry.source + ')' });
		}
	}
	return issues;
};
