import fs from 'node:fs/promises';
import path from 'node:path';
import { getAggregatePath, getContextPath } from '../../utils/architecture.js';
import ts from 'typescript';
type MethodParam = { name: string; type: string };
export type RepositoryMethod = { name: string; params: MethodParam[]; responseType: string };
type UseCasesInfo = { mirror?: boolean; repositoryInterfaceName: string | null; domainName: string | null; methods: string[] };
type ProviderInfo = { providerName: string; services: Map<string, string> };

export const parseProviderInfo = (content: string): ProviderInfo => {
	const source = ts.createSourceFile('Composition.ts', content, ts.ScriptTarget.Latest, true);
	const services = new Map<string, string>();
	const aliases = new Map<string, string>();
	for (const statement of source.statements) {
		if (
			ts.isImportDeclaration(statement) &&
			statement.importClause?.namedBindings &&
			ts.isNamedImports(statement.importClause.namedBindings)
		) {
			for (const specifier of statement.importClause.namedBindings.elements)
				aliases.set(specifier.name.text, specifier.propertyName?.text ?? specifier.name.text);
		}
	}
	const unwrap = (expression: ts.Expression): ts.Expression =>
		ts.isParenthesizedExpression(expression) ? unwrap(expression.expression) : expression;
	const returnValues = (fn: ts.ArrowFunction | ts.FunctionExpression): ts.Expression[] => {
		if (!ts.isBlock(fn.body)) return [unwrap(fn.body)];
		const values: ts.Expression[] = [];
		const visit = (node: ts.Node) => {
			if (ts.isReturnStatement(node) && node.expression) values.push(unwrap(node.expression));
			else if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
		};
		ts.forEachChild(fn.body, visit);
		return values;
	};
	const visit = (node: ts.Node) => {
		if (ts.isPropertyAssignment(node) && node.name.getText(source).replace(/['"]/g, '') === 'register') {
			const register = unwrap(node.initializer);
			if (ts.isArrowFunction(register) || ts.isFunctionExpression(register)) {
				for (const value of returnValues(register)) {
					if (!ts.isObjectLiteralExpression(value)) continue;
					for (const property of value.properties) {
						if (!ts.isPropertyAssignment(property)) continue;
						const factory = unwrap(property.initializer);
						if (!ts.isArrowFunction(factory) && !ts.isFunctionExpression(factory)) continue;
						for (const instance of returnValues(factory)) {
							if (ts.isNewExpression(instance) && ts.isIdentifier(instance.expression)) {
								services.set(
									property.name.getText(source).replace(/['"]/g, ''),
									aliases.get(instance.expression.text) ?? instance.expression.text
								);
							}
						}
					}
				}
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return { providerName: 'Composition', services };
};

export const parseUseCasesInfo = (content: string): UseCasesInfo => {
	const source = ts.createSourceFile('UseCases.ts', content, ts.ScriptTarget.Latest, true);
	const imported = new Map<string, string>();
	for (const statement of source.statements) {
		if (
			!ts.isImportDeclaration(statement) ||
			!ts.isStringLiteral(statement.moduleSpecifier) ||
			!statement.moduleSpecifier.text.includes('/Domain')
		)
			continue;
		const bindings = statement.importClause?.namedBindings;
		if (bindings && ts.isNamedImports(bindings))
			for (const item of bindings.elements) imported.set(item.name.text, item.propertyName?.text ?? item.name.text);
	}
	const methods: string[] = [];
	let repositoryInterfaceName: string | null = null;
	for (const statement of source.statements)
		if (ts.isClassDeclaration(statement)) {
			for (const clause of statement.heritageClauses ?? []) {
				const node = clause.types[0]?.expression;
				if (node && ts.isCallExpression(node) && node.expression.getText(source) === 'ClassMirror.of') {
					const port = imported.get(node.typeArguments?.[0]?.getText(source) ?? '');
					if (port) return { repositoryInterfaceName: port, domainName: 'Domain', methods: [], mirror: true };
				}
			}
			for (const member of statement.members) {
				if (!ts.isPropertyDeclaration(member) || !member.type || !ts.isIndexedAccessTypeNode(member.type)) continue;
				const owner = member.type.objectType.getText(source);
				if (!imported.has(owner)) continue;
				repositoryInterfaceName = imported.get(owner)!;
				methods.push(member.name.getText(source));
			}
			if (!repositoryInterfaceName)
				for (const member of statement.members)
					if (ts.isConstructorDeclaration(member)) {
						for (const parameter of member.parameters) {
							const owner = parameter.type?.getText(source);
							if (owner && imported.has(owner)) repositoryInterfaceName = imported.get(owner)!;
						}
					}
		}
	return { repositoryInterfaceName, domainName: repositoryInterfaceName ? 'Domain' : null, methods };
};

export const parseRepositoryInterfaceMethods = (content: string, interfaceName?: string): RepositoryMethod[] => {
	const source = ts.createSourceFile('Repository.ts', content, ts.ScriptTarget.Latest, true);
	const methods: RepositoryMethod[] = [];
	for (const statement of source.statements) {
		if (!ts.isInterfaceDeclaration(statement) || (interfaceName && statement.name.text !== interfaceName)) continue;
		for (const member of statement.members) {
			const signature = ts.isPropertySignature(member) && member.type && ts.isFunctionTypeNode(member.type) ? member.type : member;
			if ((!ts.isMethodSignature(signature) && !ts.isFunctionTypeNode(signature)) || !signature.type || !member.name) continue;
			const result =
				ts.isTypeReferenceNode(signature.type) && signature.type.typeName.getText(source) === 'Promise'
					? signature.type.typeArguments?.[0]
					: signature.type;
			methods.push({
				name: member.name.getText(source),
				params: signature.parameters.map((parameter) => ({
					name: parameter.name.getText(source) + (parameter.questionToken ? '?' : ''),
					type: parameter.type?.getText(source) ?? 'unknown'
				})),
				responseType: result?.getText(source) ?? 'unknown'
			});
		}
	}
	return methods;
};

export const findRepositoryByInterface = async (
	contextName: string,
	aggregateName: string,
	repositoryInterfaceName: string
): Promise<{ filePath: string; content: string } | null> => {
	const repositoriesPath = path.join(getAggregatePath(contextName, aggregateName), 'Infrastructure', 'Repositories');
	try {
		const files = await fs.readdir(repositoriesPath);
		for (const fileName of files) {
			if (!fileName.endsWith('.ts') || fileName === 'index.ts') continue;
			const absolute = path.join(repositoriesPath, fileName);
			const content = await fs.readFile(absolute, 'utf-8');
			if (content.includes(`implements ${repositoryInterfaceName}`)) {
				return { filePath: absolute, content };
			}
		}
		return null;
	} catch {
		return null;
	}
};

const isHttpClient = (node: ts.Expression): boolean => {
	if (ts.isIdentifier(node)) return node.text === 'http';
	if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'http') return false;
	const owner = node.expression;
	return ts.isPropertyAccessExpression(owner) && owner.name.text === 'datasource' && owner.expression.kind === ts.SyntaxKind.ThisKeyword;
};

export const parseRepositoryHttpMethods = (content: string): Map<string, string> => {
	const source = ts.createSourceFile('Repository.ts', content, ts.ScriptTarget.Latest, true);
	const methods = new Map<string, string>();
	for (const statement of source.statements)
		if (ts.isClassDeclaration(statement)) {
			for (const member of statement.members)
				if (ts.isMethodDeclaration(member) && member.body) {
					const visit = (node: ts.Node): void => {
						if (
							ts.isCallExpression(node) &&
							ts.isPropertyAccessExpression(node.expression) &&
							isHttpClient(node.expression.expression) &&
							/^(get|post|put|delete|head|options|patch)$/.test(node.expression.name.text)
						) {
							methods.set(member.name.getText(source), node.expression.name.text);
						}
						ts.forEachChild(node, visit);
					};
					visit(member.body);
				}
		}
	return methods;
};

export const getCompositionFile = async (context: string): Promise<string | null> => {
	const targetPath = path.join(getContextPath(context), 'Composition.ts');
	try {
		await fs.access(targetPath);
		return targetPath;
	} catch {
		return null;
	}
};

export const resolveDomainInterfaceFile = async ({
	contextName,
	domainName,
	interfaceName
}: {
	contextName: string;
	domainName: string;
	interfaceName: string;
}): Promise<string | null> => {
	const portsPath = path.join(getAggregatePath(contextName, domainName), 'Domain', 'Ports');
	const preferredPath = path.join(portsPath, `${interfaceName.replace(/^I(?=[A-Z])/, '')}.ts`);
	const legacyPath = path.join(portsPath, `${interfaceName}.ts`);

	for (const candidate of [preferredPath, legacyPath]) {
		try {
			await fs.access(candidate);
			return candidate;
		} catch {
			// Try the next candidate.
		}
	}

	try {
		const files = await fs.readdir(portsPath);
		for (const fileName of files) {
			if (!fileName.endsWith('.ts') || fileName === 'index.ts') continue;
			const candidate = path.join(portsPath, fileName);
			const content = await fs.readFile(candidate, 'utf-8');
			const escapedName = interfaceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			if (new RegExp(`export\\s+interface\\s+${escapedName}\\b`).test(content)) {
				return candidate;
			}
		}
	} catch {
		return null;
	}

	return null;
};
