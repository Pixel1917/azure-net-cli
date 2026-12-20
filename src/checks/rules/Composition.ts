import path from 'node:path';
import ts from 'typescript';
import { location, type Issue } from '../architecture.js';
import { technical, issueAt, type Rule } from '../core/ProjectAnalysis.js';

export const cycles = (edges: Map<string, string[]>, nodes: Map<string, ts.Node>) => {
	const issues: Issue[] = [];
	const visited = new Set<string>(),
		stack: string[] = [];
	const visit = (key: string) => {
		if (!edges.has(key)) return;
		const start = stack.indexOf(key);
		if (start >= 0) {
			const chain = [...stack.slice(start), key].map((id) => id.slice(id.lastIndexOf('#') + 1));
			issues.push(issueAt(nodes.get(key)!, 'Circular provider dependency detected: ' + chain.join(' -> ')));
			return;
		}
		if (visited.has(key)) return;
		visited.add(key);
		stack.push(key);
		for (const dep of edges.get(key)!) visit(dep);
		stack.pop();
	};
	for (const key of edges.keys()) visit(key);
	return issues;
};
export const isAsync = (node: ts.Node | undefined) =>
	node && ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
export const composition: Rule = (project) => {
	const issues: Issue[] = [];
	const graph = project.graph;
	const edges = new Map<string, string[]>(),
		nodes = new Map<string, ts.Node>();
	const implemented = new Map<string, Set<string>>();
	for (const file of project.sources.keys()) {
		const p = location(file);
		if (p[0] !== 'Contexts' || technical(file)) continue;
		if (p[1] === 'SharedKernel') {
			if (p[2] === 'Composition.ts') issues.push({ file, line: 1, message: 'SharedKernel cannot own a CompositionRoot' });
			continue;
		}
		if (p[4] === 'Repositories' || p[4] === 'UseCases') {
			const root = path.resolve('src/app/Contexts', p[1]!);
			const layers = implemented.get(root) ?? new Set();
			layers.add(p[4]);
			implemented.set(root, layers);
		}
	}
	for (const [root, layers] of implemented) {
		const file = path.join(root, 'Composition.ts');
		if (layers.size === 2 && !project.files.has(file))
			issues.push({ file, line: 1, message: 'A context with repositories and use cases needs Composition.ts' });
	}
	for (const [key, node] of graph.bindings) {
		if (!ts.isNewExpression(node) || !graph.api(node.expression, 'CompositionRoot') || technical(node.getSourceFile().fileName)) continue;
		const props = graph.objectProperties(node.getSourceFile().fileName, node.arguments?.[0]);
		const get = (name: string) =>
			[...props].reverse().find((p) => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name);
		const value = (p: ts.ObjectLiteralElementLike | undefined) =>
			p && ts.isPropertyAssignment(p) ? p.initializer : p && ts.isShorthandPropertyAssignment(p) ? p.name : undefined;
		const register = get('register');
		const fn = value(register);
		if (register && (isAsync(register) || isAsync(fn) || (fn && isAsync(graph.bindings.get(graph.resolve(fn) ?? '')))))
			issues.push(issueAt(register, 'CompositionRoot.register must be synchronous'));
		const deps: string[] = [];
		const dependency = get('dependsOn');
		if (dependency)
			for (const prop of graph.objectProperties(dependency.getSourceFile().fileName, value(dependency))) {
				const expr = value(prop);
				if (!expr) continue;
				const target = ts.isCallExpression(expr) ? expr.expression : expr;
				if (ts.isPropertyAccessExpression(target) && target.name.text === 'resolve') {
					issues.push(issueAt(expr, 'Pass the CompositionRoot itself to dependsOn, not .resolve'));
					const id = graph.resolve(target.expression);
					if (id) deps.push(id);
				} else {
					const id = graph.resolve(expr);
					if (id) deps.push(id);
				}
			}
		edges.set(key, deps);
		nodes.set(key, node);
	}
	return [...issues, ...cycles(edges, nodes)];
};
