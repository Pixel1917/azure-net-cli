import ts from 'typescript';
import { location, type Issue } from '../architecture.js';
import { technical, type Rule } from '../core/ProjectAnalysis.js';
import path from 'node:path';
const interfaceName = (name: string): boolean => /^I[A-Z]/.test(name);
const dependencyName = (name: string): boolean => /(?:Repository|Datasource|DataSource|UseCases)$/i.test(name);
const entityName = (name: ts.EntityName): string => (ts.isIdentifier(name) ? name.text : name.right.text);

export const domain: Rule = (project) => {
	const issues: Issue[] = [];
	const barrels = new Set<string>();
	for (const [file, source] of project.sources) {
		if (technical(file)) continue;
		const parts = location(file);
		const context = parts[0] === 'Contexts';
		const domain = context && parts[parts[1] === 'SharedKernel' ? 2 : 3] === 'Domain';

		const issue = (node: ts.Node, message: string): void => {
			issues.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, message });
		};
		const basename = path.basename(file).replace(/(?:\.d)?\.[^.]+$/, '');
		if (domain) {
			const offset = parts[1] === 'SharedKernel' ? 2 : 3;
			const dirs = parts.slice(offset, -1);
			let dir = path.dirname(file);
			for (let i = dirs.length - 1; i >= 0; i--) {
				if (
					i === 0 ||
					(i === 1 && ['Resources', 'Ports', 'Enums', 'DTO'].includes(dirs[i]!)) ||
					(i === 2 && dirs[1] === 'DTO' && ['Commands', 'Queries'].includes(dirs[i]!))
				)
					barrels.add(path.join(dir, 'index.ts'));
				dir = path.dirname(dir);
			}
			if (dirs[1] === 'DTO') {
				const category = dirs[2];
				if ((!category && basename !== 'index') || (category && !['Commands', 'Queries'].includes(category)))
					issue(source, 'DTO files belong in Commands or Queries');
				else if (category && basename !== 'index') {
					const suffix = category === 'Commands' ? 'Command' : 'Query';
					if (
						!basename.endsWith(suffix) ||
						!source.statements.some(
							(n) =>
								(ts.isInterfaceDeclaration(n) || ts.isClassDeclaration(n) || ts.isTypeAliasDeclaration(n)) &&
								n.name?.text.endsWith(suffix) &&
								n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
						)
					)
						issue(source, 'DTO file and exported declaration must end with ' + suffix);
				}
			}
		}
		const resourceIndex = parts.indexOf('Resources');
		const resource = domain && resourceIndex >= 0;
		const resourcePart = resource && parts.slice(resourceIndex + 1, -1).some((part) => part.endsWith('Resource'));
		const resourceDeclarations = source.statements.filter(
			(statement) =>
				(ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) &&
				statement.name?.text.endsWith('Resource') &&
				statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
		);
		if (resource && basename !== 'index') {
			if ((!resourcePart || resourceDeclarations.length > 0) && !basename.endsWith('Resource'))
				issue(source, 'File name must end with Resource');
			if (basename.endsWith('Resource') && resourceDeclarations.length === 0)
				issue(source, 'Resource file must export a class/interface/type whose name ends with Resource');
		}
		const suffix = parts.includes('Repositories')
			? 'Repository'
			: parts.includes('UseCases')
				? 'UseCases'
				: parts.includes('Services')
					? 'Service'
					: null;
		if (context && suffix && basename !== 'index' && !basename.endsWith(suffix)) issue(source, `File name must end with ${suffix}`);
		if (domain && basename === 'index' && !source.statements.every((n) => ts.isExportDeclaration(n) || ts.isEmptyStatement(n)))
			issue(source, 'index.ts must contain only exports. Move declarations to separate files');
		if (domain && basename !== 'index' && interfaceName(basename))
			issue(source, 'Domain file names must not start with "I". Keep "I" only in interface/type names');

		// Preserve imported names so aliases cannot disguise concrete dependencies.
		const imported = new Map<string, string>();
		const classes = new Set<string>();
		for (const statement of source.statements) {
			if (ts.isClassDeclaration(statement) && statement.name) classes.add(statement.name.text);
			if (ts.isImportDeclaration(statement)) {
				if (statement.importClause?.name && ts.isStringLiteral(statement.moduleSpecifier)) {
					const name = path.basename(statement.moduleSpecifier.text).replace(/\.[cm]?[jt]sx?$/, '');
					if (dependencyName(name)) imported.set(statement.importClause.name.text, name);
				}
				const bindings = statement.importClause?.namedBindings;
				if (bindings && ts.isNamedImports(bindings))
					for (const item of bindings.elements) imported.set(item.name.text, (item.propertyName ?? item.name).text);
			}
		}
		const original = (name: string): string => imported.get(name) ?? name;
		const isInterface = (name: string) => {
			const graph = project.graph;
			const id = graph.lookup(graph.key(file, name));
			const declaration = id && graph.declarations.get(id);
			return declaration
				? ts.isInterfaceDeclaration(declaration) || ts.isTypeAliasDeclaration(declaration)
				: interfaceName(original(name)) && !classes.has(name);
		};
		const typeNames = (node: ts.Node | undefined): string[] => {
			if (!node) return [];
			const names: string[] = [];
			const visit = (child: ts.Node): void => {
				if (ts.isTypeReferenceNode(child)) names.push(entityName(child.typeName));
				ts.forEachChild(child, visit);
			};
			visit(node);
			return names;
		};
		const visit = (node: ts.Node): void => {
			if (
				context &&
				ts.isCallExpression(node) &&
				ts.isPropertyAccessExpression(node.expression) &&
				node.expression.name.text === 'of' &&
				project.graph.api(node.expression.expression, 'ClassMirror')
			) {
				const contract = node.typeArguments?.[0];
				if (contract && ts.isTypeReferenceNode(contract) && !isInterface(entityName(contract.typeName)))
					issue(node, 'ClassMirror.of must use a repository interface, not a concrete class');
			}
			if (ts.isEnumDeclaration(node)) {
				if (!node.name.text.endsWith('Enum')) issue(node, `Enum "${node.name.text}" must end with Enum`);
				if (parts.slice(0, -1).includes('Enums') && basename !== 'index' && !basename.endsWith('Enum'))
					issue(node, 'Enum file name must end with Enum');
			}
			if (context && (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node))) {
				if (ts.isInterfaceDeclaration(node) && !interfaceName(node.name.text))
					issue(node, `Interface "${node.name.text}" must start with "I" and have uppercase second letter`);
				if (domain && ts.isTypeAliasDeclaration(node) && !/^[IT][A-Z]/.test(node.name.text))
					issue(node, `Type "${node.name.text}" must start with "I" or "T"`);
			}
			if (
				context &&
				suffix &&
				(ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) &&
				(!node.name || !node.name.text.endsWith(suffix))
			)
				issue(node, `Class/interface name must end with ${suffix}`);
			if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
				const name = node.name?.text ?? basename;
				if (
					/(Repository|UseCases|Presenter)$/.test(name) ||
					parts.some((part) => ['Repositories', 'UseCases', 'Presenters'].includes(part))
				) {
					for (const member of node.members) {
						if (!ts.isConstructorDeclaration(member)) continue;
						for (const parameter of member.parameters) {
							const names = typeNames(parameter.type);
							const parameterName = ts.isIdentifier(parameter.name) ? parameter.name.text : '';
							const initializer = parameter.initializer;
							let initializerName = '';
							if (initializer && (ts.isNewExpression(initializer) || ts.isCallExpression(initializer))) {
								const expression = initializer.expression;
								if (ts.isIdentifier(expression)) initializerName = original(expression.text);
							}
							const dependency =
								/(?:repo|repository|datasource|usecases?)$/i.test(parameterName) ||
								names.some((name) => dependencyName(original(name))) ||
								dependencyName(initializerName);
							if (!dependency) continue;
							if (
								!parameter.type ||
								!names.length ||
								names.some((name) => dependencyName(original(name)) && !isInterface(name)) ||
								!names.some(isInterface)
							)
								issue(
									parameter,
									`Constructor dependency "${parameterName}" must use an interface for repository/datasource/usecase dependencies`
								);
						}
					}
				}
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}

	for (const file of barrels)
		if (!project.files.has(file))
			issues.push({ file, line: 1, message: 'Missing public Domain index.ts', suggestion: 'Run azure-net generate domain-indexes' });
	return issues;
};
