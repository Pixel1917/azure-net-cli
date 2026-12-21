import ts from 'typescript';
import { type Issue } from '../architecture.js';
import { technical, issueAt, type Rule } from '../core/ProjectAnalysis.js';
import { isStandaloneFunction, scopeOffset } from '../functionRules.js';
export const functions: Rule = (project) => {
	const issues: Issue[] = [];

	for (const [file, source] of project.sources) {
		if (technical(file)) continue;
		const parts = project.location(file);
		const restricted = parts[0] === 'Contexts' || scopeOffset(parts) >= 0;

		const visit = (node: ts.Node): void => {
			const message =
				ts.isFunctionDeclaration(node) && node.body
					? 'Function declarations are forbidden; use arrow functions outside Contexts/Scopes or class methods'
					: restricted && isStandaloneFunction(node)
						? 'Contexts and Scopes cannot declare standalone functions; move the behavior into a helper class'
						: null;
			if (message) issues.push({ ...issueAt(node, message), kind: ts.isFunctionDeclaration(node) ? 'declaration' : 'standalone' });
			ts.forEachChild(node, visit);
		};
		visit(source);
	}

	return issues;
};
