import path from 'node:path';
import ts from 'typescript';
import { isPage, routeTree } from '../../generate/routes/RouteTree.js';
import { issueAt, technical, type Rule } from '../core/ProjectAnalysis.js';
import type { Issue } from '../architecture.js';

export const routes: Rule = (project) => {
	const issues: Issue[] = [];
	const { bindings, resolve, api, unwrap } = project.graph;
	const routers = [...bindings.values()].filter(
		(v): v is ts.NewExpression => ts.isNewExpression(v) && !technical(v.getSourceFile().fileName) && api(v.expression, 'Router')
	);
	if (!routers.length) return [];
	const root = path.join(project.root, 'routes');
	const paths: string[][] = [];
	const pageFiles = new Map<string, string>();
	for (const file of project.files) {
		if (!file.startsWith(root + path.sep) || !isPage(path.basename(file))) continue;
		const parts = path.relative(root, file).split(path.sep).slice(0, -1);
		if (parts.some((part) => part.startsWith('.'))) continue;
		paths.push(parts);
		pageFiles.set('/' + parts.join('/'), file);
	}
	let tree;
	try {
		tree = routeTree(paths);
	} catch (e) {
		return [{ file: root, line: 1, message: String(e) }];
	}
	const pages = new Map([tree, ...tree.children].flatMap((g) => g.pages.map((p) => [p.path, p.id] as const)));
	const registered = new Set<string>();
	let incomplete = false;
	const value = (input: ts.Expression | undefined) => {
		if (!input) return;
		const node = unwrap(input);
		return bindings.get(resolve(node) ?? '') ?? node;
	};
	const property = (node: ts.Expression | undefined, name: string) => {
		if (!node) return;
		const key = project.graph
			.objectProperties(node.getSourceFile().fileName, node)
			.reverse()
			.find((p) => p.name?.getText().replace(/['"]/g, '') === name);
		if (key && ts.isShorthandPropertyAssignment(key)) return value(key.name);
		if (key && ts.isPropertyAssignment(key)) return value(key.initializer);
	};
	const allowsUnknown = routers.every((router) => {
		const policy = property(router.arguments?.[1], 'unknownRoutes');
		return policy && ts.isStringLiteralLike(policy) && policy.text === 'allow';
	});
	for (const router of routers) {
		let dynamic = false;
		const seen = new Set<string>();
		const active = new Set<ts.Node>();
		const visit = (input: ts.Expression | undefined): void => {
			if (!input || active.has(input)) {
				dynamic = true;
				return;
			}
			active.add(input);
			const node = unwrap(input);
			if (ts.isArrayLiteralExpression(node)) node.elements.forEach(visit);
			else if (ts.isSpreadElement(node)) visit(node.expression);
			else if (ts.isCallExpression(node)) {
				const pagesArg = property(node.arguments[1], 'pages');
				const url = value(node.arguments[0]);
				if (pagesArg) visit(pagesArg);
				else if (
					url &&
					ts.isStringLiteralLike(url) &&
					(/page/i.test(node.expression.getText()) || property(node.arguments[1], 'routeId') || api(node.expression, 'page'))
				) {
					const id = property(node.arguments[1], 'routeId');
					if (seen.has(url.text)) issues.push(issueAt(node, 'Duplicate registered page ' + url.text));
					seen.add(url.text);
					registered.add(url.text);
					const actual = pages.get(url.text);
					if (!actual) issues.push({ ...issueAt(node, 'No SvelteKit page for ' + url.text), severity: 'warning' });
					else if (id && ts.isStringLiteralLike(id) && id.text !== actual)
						issues.push(issueAt(id, 'Expected routeId ' + actual + ' for ' + url.text));
					else if (id && !ts.isStringLiteralLike(id)) dynamic = true;
				} else dynamic = true;
			} else visit(bindings.get(resolve(node) ?? ''));
			active.delete(input);
		};
		visit(router.arguments?.[0]);
		incomplete ||= dynamic;
		if (dynamic) issues.push({ ...issueAt(router, 'Dynamic Router configuration: verify page coverage manually'), severity: 'warning' });
	}
	if (!incomplete)
		for (const [url, id] of pages)
			if (!registered.has(url))
				issues.push({
					file: pageFiles.get(id)!,
					line: 1,
					severity: allowsUnknown ? 'warning' : 'error',
					message: 'Unregistered page ' + url,
					suggestion: 'Run azure-net generate routes'
				});
	return issues;
};
