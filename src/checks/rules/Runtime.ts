import path from 'node:path';
import ts from 'typescript';
import { issueAt, technical, type Rule } from '../core/ProjectAnalysis.js';
import { dependencies, type Issue } from '../architecture.js';
import { scriptRegions } from '../../utils/importOrder.js';

export const runtime: Rule = (project) => {
	const issues: Issue[] = [];
	for (const [file, text] of project.configs)
		for (const dep of dependencies(text, file)) {
			if (['@azure-net/kit/plugin', '@azure-net/kit/edges/plugin'].includes(dep.source))
				issues.push({ file, line: dep.line, message: 'Remove AzureNetPlugin; connect createServerHooks and createClientHooks.' });
		}
	const { bindings, api, resolve } = project.graph;
	const providers = new Set<string>(),
		roots = new Set<string>(),
		apps = new Set<string>();
	for (const [id, value] of bindings) {
		if (technical(value.getSourceFile().fileName)) continue;
		if (ts.isNewExpression(value)) {
			if (api(value.expression, 'AzureNetKitApp')) apps.add(id);
			if (api(value.expression, 'CompositionRoot')) roots.add(id);
		}
		if (ts.isCallExpression(value) && api(value.expression, 'createProvider')) providers.add(id);
	}
	const warn = (file: string, message: string) => issues.push({ file, message, line: 1, severity: 'warning' });
	for (const kind of ['hooks', 'hooks.client', 'hooks.server']) {
		const files = ['ts', 'js'].map((ext) => path.join(project.root, kind + '.' + ext)).filter((f) => project.files.has(f));
		if (files.length > 1) issues.push({ file: files[0]!, line: 1, message: 'Conflicting hooks: keep only one .ts or .js file' });
		if (!apps.size) continue;
		const file = files[0];
		if (!file) {
			if (kind === 'hooks.server')
				issues.push({
					file: path.join(project.root, 'hooks.server.ts'),
					line: 1,
					message: 'Missing server hooks. Connect createServerHooks(app).'
				});
			continue;
		}
		const source = project.sources.get(file)!;
		const expected = kind === 'hooks.server' ? 'createServerHooks' : kind === 'hooks.client' ? 'createClientHooks' : undefined;
		if (!expected) continue;
		let wired = false,
			handle = false,
			custom = false;
		for (const stmt of source.statements) {
			if (ts.isExportDeclaration(stmt)) {
				custom = true;
				if (
					!stmt.exportClause ||
					(ts.isNamedExports(stmt.exportClause) && stmt.exportClause.elements.some((e) => e.name.text === 'handle'))
				)
					handle = true;
			}
			if (ts.canHaveModifiers(stmt) && ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
				if (ts.isVariableStatement(stmt))
					handle ||= stmt.declarationList.declarations.some((d) =>
						ts.isIdentifier(d.name)
							? d.name.text === 'handle'
							: d.name.elements.some((e) => ts.isBindingElement(e) && e.name.getText(source) === 'handle')
					);
				if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === 'handle') handle = true;
			}
		}
		const visit = (node: ts.Node) => {
			if (ts.isCallExpression(node) && api(node.expression, expected) && node.arguments[0] && apps.has(resolve(node.arguments[0]) ?? ''))
				wired = true;
			ts.forEachChild(node, visit);
		};
		visit(source);
		if (kind === 'hooks.server' && !handle && !custom) issues.push({ file, line: 1, message: 'Missing exported server handle' });
		else if (!wired) warn(file, 'Cannot verify ' + expected + ' wiring statically. Review the hook exports.');
	}
	const layout = path.join(project.root, 'routes/+layout.svelte');
	let registered = false;
	for (const [file, source] of project.sources) {
		if (technical(file)) continue;
		const text = project.svelte.get(file);
		const modules = text
			? scriptRegions(text, file).filter((r) => /\bmodule\b/.test(text.slice(text.lastIndexOf('<script', r.start), r.start)))
			: [];
		const visit = (node: ts.Node, deferred = false): void => {
			if (ts.isFunctionLike(node) && file !== layout) return;
			if (ts.isCallExpression(node)) {
				const callee = node.expression;
				const moduleScope = !text || modules.some((r) => node.getStart(source) >= r.start && node.end <= r.end);
				if (
					ts.isPropertyAccessExpression(callee) &&
					callee.name.text === 'register' &&
					apps.has(resolve(callee.expression) ?? '') &&
					file === layout
				) {
					registered = true;
					if (moduleScope || deferred)
						issues.push(
							issueAt(node, 'Call app.register() synchronously in the root layout instance script, not a module script or callback')
						);
				}
				if (moduleScope && !deferred) {
					const provider = providers.has(resolve(callee) ?? '');
					const root =
						ts.isPropertyAccessExpression(callee) && callee.name.text === 'resolve' && roots.has(resolve(callee.expression) ?? '');
					if (provider || root)
						issues.push(
							issueAt(node, 'Do not resolve request-scoped dependencies at module level. Resolve inside a factory or component.')
						);
				}
			}
			ts.forEachChild(node, (child) =>
				visit(
					child,
					deferred ||
						ts.isFunctionLike(node) ||
						(ts.isPropertyDeclaration(node) && !node.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword))
				)
			);
		};
		visit(source);
	}
	if (!project.local && apps.size && !registered) {
		const content = project.svelte.get(layout);
		if (content && /\bregister\b|\bimport\b/.test(content) && !content.includes('#bootstrap'))
			warn(layout, 'Cannot verify custom layout initialization. Check app.register().');
		else issues.push({ file: layout, line: 1, message: 'Missing app.register() in the root layout' });
	}
	return issues;
};
