import fs from 'node:fs/promises';
import path from 'node:path';
import prompts from 'prompts';
import ts from 'typescript';
import { validatorRules } from './validatorRules.js';
import { selectWorkspace } from '../../utils/architecture.js';

import { importResolver } from '../../checks/architecture.js';
import {
	findDtoImport,
	resolveTypeFile,
	addRuntimeImports,
	findInterfaceBodyByExportGraph,
	findInterfaceBodyByScan
} from './ValidatorSource.js';

const listDirectories = async (targetPath: string): Promise<string[]> => {
	try {
		const items = await fs.readdir(targetPath, { withFileTypes: true });
		return items.filter((item) => item.isDirectory()).map((item) => item.name);
	} catch {
		return [];
	}
};

const listValidatorFiles = async (targetPath: string): Promise<string[]> => {
	try {
		const files = await fs.readdir(targetPath);
		return files.filter((item) => item.endsWith('.ts') && item !== 'index.ts');
	} catch {
		return [];
	}
};

const extractValidatorTypeName = (source: ts.SourceFile): string | null => {
	for (const statement of source.statements)
		if (ts.isClassDeclaration(statement)) {
			const type = statement.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.typeArguments?.[0];
			if (type) return type.getText(source);
		}

	const typeMatch = source.text.match(/=\s*[A-Za-z0-9_]+<\s*([^>]+?)\s*>\s*\(\)/m);
	if (!typeMatch) return null;
	return String(typeMatch[1]).trim();
};

type InterfaceField = {
	name: string;
	optional: boolean;
	type: string;
};

export const extractInterfaceFields = (body: string): InterfaceField[] => {
	const source = ts.createSourceFile('Type.ts', 'interface IType {' + body + '}', ts.ScriptTarget.Latest, true);
	const declaration = source.statements.find(ts.isInterfaceDeclaration);
	return (
		declaration?.members.flatMap((member) => {
			if (
				!ts.isPropertySignature(member) ||
				!member.type ||
				(!ts.isIdentifier(member.name) && !ts.isStringLiteral(member.name) && !ts.isNumericLiteral(member.name))
			)
				return [];
			return [{ name: member.name.text, optional: Boolean(member.questionToken), type: member.type.getText(source) }];
		}) ?? []
	);
};

const buildRulesArray = (field: InterfaceField): string => {
	const ruleCalls: string[] = [];
	if (!field.optional) {
		ruleCalls.push('rules.required()');
	}

	if (field.type === 'string') {
		ruleCalls.push('rules.string()');
	} else if (field.type === 'number') {
		ruleCalls.push('rules.number()');
	}

	return `[${ruleCalls.join(', ')}]`;
};

export const updateRulesObject = (content: string, fields: InterfaceField[], generatedRules?: string): string | null => {
	const source = ts.createSourceFile('Validator.ts', content, ts.ScriptTarget.Latest, true);
	let object: ts.ObjectLiteralExpression | undefined;
	const unwrap = (node: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node);
	const visit = (node: ts.Node): void => {
		if (ts.isMethodDeclaration(node) && node.name.getText(source) === 'rules' && node.body) {
			for (const statement of node.body.statements)
				if (ts.isReturnStatement(statement) && statement.expression) {
					const body = unwrap(statement.expression);
					if (ts.isObjectLiteralExpression(body)) object ??= body;
				}
		}
		if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'rules') {
			const argument = node.arguments[0];
			if (argument && ts.isArrowFunction(argument) && !ts.isBlock(argument.body)) {
				const body = unwrap(argument.body);
				if (ts.isObjectLiteralExpression(body)) object ??= body;
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	if (!object) return null;
	const names = new Set(
		object.properties.flatMap((property) =>
			property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) || ts.isNumericLiteral(property.name))
				? [property.name.text]
				: []
		)
	);
	const generated = new Map<string, string>();
	if (generatedRules) {
		const generatedSource = ts.createSourceFile('Rules.ts', 'const rules = ' + generatedRules, ts.ScriptTarget.Latest, true);
		const statement = generatedSource.statements[0];
		const initializer = statement && ts.isVariableStatement(statement) ? statement.declarationList.declarations[0]?.initializer : undefined;
		if (initializer && ts.isObjectLiteralExpression(initializer))
			for (const property of initializer.properties) {
				if (ts.isPropertyAssignment(property))
					generated.set(property.name.getText(generatedSource).replace(/^['"]|['"]$/g, ''), property.initializer.getText(generatedSource));
			}
	}
	const candidates = generatedRules ? [...generated.keys()].map((name) => ({ name, optional: false, type: '' })) : fields;
	const additions = candidates
		.filter((field) => !names.has(field.name))
		.map((field) => '\t\t' + JSON.stringify(field.name) + ': ' + (generated.get(field.name) ?? buildRulesArray(field)) + ',');
	if (!additions.length) return content;
	const last = object.properties.at(-1);
	let result = content.slice(0, object.end - 1) + '\n' + additions.join('\n') + '\n\t' + content.slice(object.end - 1);
	if (last && !object.properties.hasTrailingComma) result = result.slice(0, last.end) + ',' + result.slice(last.end);
	if (generatedRules && additions.some((line) => line.includes('r.')) && !object.properties.length) {
		const imported = source.statements.filter(ts.isImportDeclaration).some((i) => {
			const bindings = i.importClause?.namedBindings;
			return bindings && ts.isNamedImports(bindings) && bindings.elements.some((spec) => spec.name.text === 'r');
		});
		if (!imported) result = "import { rules as r } from '@azure-net/kit/validation';\n" + result;
	}
	return result;
};

export default async function updateValidator(): Promise<void> {
	const workspace = await selectWorkspace();
	if (!workspace) return;
	const presentationPath = path.join(workspace.path, 'Scopes');
	const presenterFolders = await listDirectories(presentationPath);
	if (!presenterFolders.length) {
		console.error(`❌ No presenter folders found in ${presentationPath}`);
		process.exitCode = 1;
		return;
	}

	const { presenterFolder } = await prompts({
		type: 'select',
		name: 'presenterFolder',
		message: 'Select presenter folder:',
		choices: presenterFolders.map((item) => ({ title: item, value: item })),
		initial: 0
	});

	if (!presenterFolder) {
		process.exitCode = 1;
		return;
	}

	const validatorFolderPath = path.join(presentationPath, String(presenterFolder), 'Validators');
	const validators = await listValidatorFiles(validatorFolderPath);
	if (!validators.length) {
		console.error(`❌ No validators found in ${validatorFolderPath}`);
		process.exitCode = 1;
		return;
	}

	const { validatorFile } = await prompts({
		type: 'select',
		name: 'validatorFile',
		message: 'Select validator file:',
		choices: validators.map((item) => ({ title: item, value: item })),
		initial: 0
	});

	if (!validatorFile) {
		process.exitCode = 1;
		return;
	}

	const validatorPath = path.join(validatorFolderPath, String(validatorFile));
	const validatorContent = await fs.readFile(validatorPath, 'utf-8');

	const source = ts.createSourceFile('Validator.ts', validatorContent, ts.ScriptTarget.Latest, true);
	const local = extractValidatorTypeName(source);
	if (!local) {
		console.error('❌ Unable to resolve validator generic type.');
		process.exitCode = 1;
		return;
	}

	const dto = findDtoImport(source, local);
	if (!dto) {
		console.error(`❌ Unable to find import for type "${local}".`);
		process.exitCode = 1;
		return;
	}

	const { importPath, typeName } = dto;
	const resolve = await importResolver();
	const typeFilePath = await resolveTypeFile(resolve(validatorPath, importPath));
	if (!typeFilePath) {
		console.error(`❌ Unable to resolve type file path from import "${importPath}".`);
		process.exitCode = 1;
		return;
	}

	const classBased = source.statements.some(ts.isClassDeclaration);
	let interfaceBody = classBased ? '' : await findInterfaceBodyByExportGraph(typeFilePath, typeName);
	if (interfaceBody === null) {
		interfaceBody = await findInterfaceBodyByScan(path.dirname(typeFilePath), typeName);
	}
	if (interfaceBody === null) {
		console.error(`❌ Interface "${typeName}" not found in ${typeFilePath}`);
		process.exitCode = 1;
		return;
	}

	const interfaceFields = extractInterfaceFields(interfaceBody);
	if (!interfaceFields.length && !classBased) {
		console.log('ℹ️ Interface has no explicit keys to transfer into rules.');
		return;
	}

	const runtimeTypes = new Set<string>();
	const generated = classBased
		? validatorRules(
				typeName,
				path.dirname(typeFilePath),
				[typeName],
				runtimeTypes,
				'./' + path.basename(typeFilePath).replace(/\.ts$/, '.js')
			)
		: undefined;
	let updatedValidatorContent = updateRulesObject(validatorContent, interfaceFields, generated);
	if (updatedValidatorContent && updatedValidatorContent !== validatorContent && runtimeTypes.size)
		updatedValidatorContent = addRuntimeImports(source, updatedValidatorContent, runtimeTypes, importPath);
	if (!updatedValidatorContent) {
		console.error('❌ Could not locate the rules() return object in the validator.');
		process.exitCode = 1;
		return;
	}

	if (updatedValidatorContent === validatorContent) {
		console.log('ℹ️ Rules already include all keys from type.');
		return;
	}

	await fs.writeFile(validatorPath, updatedValidatorContent, 'utf-8');
	console.log(`✅ Validator updated from type: ${validatorPath}`);
}
