import ts from 'typescript';
import type { ProjectAnalysis } from './ProjectAnalysis.js';
const isKit = (name: string) => name === '@azure-net/kit' || name.startsWith('@azure-net/kit/');
export const buildGraph = (project: ProjectAnalysis) => {
	const declarations = new Map<string, ts.Node>();
	const modules = project.sources;
	const moduleFile = project.moduleFile;
	const unwrap = (node: ts.Expression): ts.Expression => {
		while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node))
			node = node.expression;
		return node;
	};
	const bindings = new Map<string, ts.Expression>();
	const references = new Map<string, string>();
	const exports = new Map<string, string>();
	const stars = new Map<string, string[]>();
	const key = (file: string, name: string): string => `${file}#${name}`;
	for (const [file, source] of modules) {
		for (const statement of source.statements) {
			if (
				(ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) &&
				statement.name
			) {
				const id = key(file, statement.name.text);
				declarations.set(id, statement);
				if (statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) exports.set(key(file, 'default'), id);
			}
			if (ts.isVariableStatement(statement)) {
				for (const declaration of statement.declarationList.declarations) {
					if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
					bindings.set(key(file, declaration.name.text), unwrap(declaration.initializer));
					if (statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword))
						exports.set(key(file, declaration.name.text), key(file, declaration.name.text));
				}
			}
			if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
				const target =
					moduleFile(file, statement.moduleSpecifier.text) ??
					(isKit(statement.moduleSpecifier.text) ? statement.moduleSpecifier.text : undefined);
				if (!target) continue;
				const clause = statement.importClause;
				if (clause?.name) references.set(key(file, clause.name.text), key(target, 'default'));
				if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings))
					for (const element of clause.namedBindings.elements)
						references.set(key(file, element.name.text), key(target, (element.propertyName ?? element.name).text));
				if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings))
					references.set(key(file, clause.namedBindings.name.text), `${target}#`);
			}
			if (ts.isExportDeclaration(statement)) {
				const target =
					statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
						? (moduleFile(file, statement.moduleSpecifier.text) ??
							(isKit(statement.moduleSpecifier.text) ? statement.moduleSpecifier.text : undefined))
						: file;
				if (!target) continue;
				if (statement.exportClause && ts.isNamedExports(statement.exportClause))
					for (const element of statement.exportClause.elements)
						exports.set(key(file, element.name.text), key(target, (element.propertyName ?? element.name).text));
				else if (!statement.exportClause) stars.set(file, [...(stars.get(file) ?? []), target]);
			}
			if (ts.isExportAssignment(statement)) bindings.set(key(file, 'default'), unwrap(statement.expression));
		}
	}
	const expressionKey = (file: string, expression: ts.Expression): string | undefined => {
		expression = unwrap(expression);
		if (ts.isIdentifier(expression)) return key(file, expression.text);
		if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)) {
			const namespace = references.get(key(file, expression.expression.text));
			if (namespace?.endsWith('#')) return namespace + expression.name.text;
		}
		return undefined;
	};
	const lookup = (id: string, seen = new Set<string>()): string | undefined => {
		if (seen.has(id)) return undefined;
		seen.add(id);
		const ref = references.get(id) ?? exports.get(id);
		if (ref && ref !== id) return lookup(ref, seen);
		if (declarations.has(id) || id.startsWith('@azure-net/kit')) return id;
		if (bindings.has(id)) {
			const alias = expressionKey(id.slice(0, id.lastIndexOf('#')), bindings.get(id)!);
			return alias ? lookup(alias, seen) : id;
		}
		const split = id.lastIndexOf('#');
		for (const target of stars.get(id.slice(0, split)) ?? []) {
			const found = lookup(key(target, id.slice(split + 1)), new Set(seen));
			if (found) return found;
		}
		return undefined;
	};
	const objectProperties = (
		file: string,
		expression: ts.Expression | undefined,
		seen = new Set<string>()
	): ts.ObjectLiteralElementLike[] => {
		if (!expression) return [];
		expression = unwrap(expression);
		const id = expressionKey(file, expression);
		if (id) {
			const target = lookup(id);
			if (!target || seen.has(target)) return [];
			seen.add(target);
			return objectProperties(target.slice(0, target.lastIndexOf('#')), bindings.get(target), seen);
		}
		if (!ts.isObjectLiteralExpression(expression)) return [];
		return expression.properties.flatMap((property) =>
			ts.isSpreadAssignment(property) ? objectProperties(file, property.expression, new Set(seen)) : [property]
		);
	};

	const resolve = (node: ts.Expression) => {
		const ref = expressionKey(node.getSourceFile().fileName, node);
		return ref ? lookup(ref) : undefined;
	};
	const api = (node: ts.Expression, name: string) => {
		const id = resolve(node);
		return !!id?.startsWith('@azure-net/kit') && id.endsWith('#' + name);
	};
	return { bindings, declarations, key, lookup, resolve, api, unwrap, objectProperties };
};
