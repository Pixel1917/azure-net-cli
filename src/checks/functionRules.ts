import ts from 'typescript';

export const scopeOffset = (parts: string[]): number => {
	if (parts[0] !== 'Presentation') return -1;
	if (parts[1] === 'Scopes') return 1;
	return parts[2] === 'Scopes' ? 2 : -1;
};

export const isStandaloneFunction = (node: ts.Node): boolean => {
	if (!ts.isFunctionDeclaration(node) && !ts.isFunctionExpression(node) && !ts.isArrowFunction(node) && !ts.isMethodDeclaration(node))
		return false;
	if (ts.isFunctionDeclaration(node) && !node.body) return false;
	// Methods and their local implementation details are not module-level helpers.
	for (let parent = node.parent; parent && !ts.isSourceFile(parent); parent = parent.parent) {
		// Functions stored under object keys are members, not standalone helpers.
		if (ts.isObjectLiteralExpression(parent)) return false;
		if (ts.isClassDeclaration(parent) || ts.isClassExpression(parent) || ts.isFunctionLike(parent)) return false;
		// Includes callbacks inside registration options and factories.
		if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) return false;
	}
	return true;
};
