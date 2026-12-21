import ts from 'typescript';
import path from 'node:path';
import { type Issue } from '../architecture.js';
import { technical, issueAt, type Rule } from '../core/ProjectAnalysis.js';
import { scopeOffset } from '../functionRules.js';
import { cycles, isAsync } from './Composition.js';

export const presentation: Rule = (project) => {
	const issues: Issue[] = [];
	const graph = project.graph;
	const edges = new Map<string, string[]>(),
		nodes = new Map<string, ts.Node>();
	const isProvider = (node: ts.Expression | undefined) => node && ts.isCallExpression(node) && graph.api(node.expression, 'createProvider');
	for (const [id, node] of graph.bindings) {
		if (!ts.isCallExpression(node) || !isProvider(node) || technical(node.getSourceFile().fileName)) continue;
		const parts = project.location(node.getSourceFile().fileName);
		const at = scopeOffset(parts);
		if (at >= 0 && parts.at(-1) !== 'index.ts') issues.push(issueAt(node, 'Register providers in the scope or store index.ts'));
		nodes.set(id, node);
		const arg = node.arguments[0];
		const factory = arg && (graph.bindings.get(graph.resolve(arg) ?? '') ?? arg);
		if (isAsync(factory)) issues.push(issueAt(node, 'createProvider factory must be synchronous'));
		const deps: string[] = [];
		const visit = (child: ts.Node) => {
			if (
				ts.isFunctionLike(child) ||
				ts.isClassLike(child) ||
				ts.isConditionalExpression(child) ||
				ts.isIfStatement(child) ||
				(ts.isBinaryExpression(child) &&
					[ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(
						child.operatorToken.kind
					))
			)
				return;
			if (ts.isCallExpression(child)) {
				const target = graph.resolve(child.expression);
				if (target) deps.push(target);
			}
			ts.forEachChild(child, visit);
		};
		if (factory && (ts.isArrowFunction(factory) || ts.isFunctionExpression(factory))) visit(factory.body);
		edges.set(id, deps);
	}
	for (const file of project.files) {
		const p = project.location(file);
		const offset = scopeOffset(p);
		if (offset < 0 || (technical(file) && !file.endsWith('.d.ts'))) continue;
		const root = p.length === offset + 3;
		const base = path.basename(file).replace(/(?:\.svelte)?\.[cm]?[jt]s$/, '');
		const source = project.sources.get(file);
		const fail = (message: string) => issues.push({ file, line: 1, message });
		if (root && p.at(-1) === 'index.ts' && source) {
			for (const stmt of source.statements) {
				if (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt) || ts.isEmptyStatement(stmt)) continue;
				if (
					ts.isVariableStatement(stmt) &&
					stmt.declarationList.flags & ts.NodeFlags.Const &&
					stmt.declarationList.declarations.every((d) => isProvider(d.initializer))
				)
					continue;
				if (
					ts.isFunctionDeclaration(stmt) ||
					(ts.isVariableStatement(stmt) &&
						stmt.declarationList.declarations.some((d) => d.initializer && ts.isArrowFunction(d.initializer)))
				)
					continue;
				issues.push(issueAt(stmt, 'Scope index.ts is for imports, exports and createProvider registrations only'));
			}
			continue;
		}
		if (root && !/^[A-Z][A-Za-z0-9]*Presenter(?:\.svelte)?\.[cm]?[jt]s$/.test(p.at(-1)!)) {
			fail('Scope root may contain only presenter files and index.ts; presenter file name must end with Presenter');
			continue;
		}
		if (!source) continue;
		if (root && !source.statements.some((n) => ts.isClassDeclaration(n) && n.name?.text === base)) {
			fail('Scope root presenter file must declare a matching Presenter class; class name must end with Presenter');
			continue;
		}
		for (const node of source.statements) {
			if (!ts.isClassDeclaration(node)) continue;
			const name = node.name?.text ?? '';
			if (
				p.includes('Presenters') ||
				name.endsWith('Presenter') ||
				(base.endsWith('Presenter') && node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
			) {
				if (!/^[A-Z][A-Za-z0-9]*Presenter$/.test(name)) issues.push(issueAt(node, 'Scope presenter class name must end with Presenter'));
				else if (base !== name) issues.push(issueAt(node, 'Scope presenter file name must end with Presenter and match the class'));
			}
			const validator = node.heritageClauses?.some(
				(c) => c.token === ts.SyntaxKind.ExtendsKeyword && c.types.some((t) => t.expression.getText(source).endsWith('Validator'))
			);
			if ((validator || name.endsWith('Validator')) && (p[offset + 2] !== 'Validators' || base !== name || !name.endsWith('Validator')))
				issues.push(issueAt(node, 'Place a matching *Validator class and file under Validators/'));
		}
	}
	return [...issues, ...cycles(edges, nodes)];
};
