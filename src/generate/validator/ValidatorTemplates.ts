import fs from 'node:fs/promises';
import path from 'node:path';
import { validationPath } from '../../utils/coreArtifacts.js';
import ts from 'typescript';
export const getBaseValidators = async (): Promise<string[]> => {
	const validatorPath = validationPath();
	try {
		const files = await fs.readdir(validatorPath);
		const names: string[] = [];
		for (const file of files.filter((item) => item.endsWith('.ts') && item !== 'index.ts')) {
			const source = ts.createSourceFile(file, await fs.readFile(path.join(validatorPath, file), 'utf8'), ts.ScriptTarget.Latest, true);
			for (const statement of source.statements)
				if (
					ts.isClassDeclaration(statement) &&
					statement.name &&
					statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) &&
					statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AbstractKeyword)
				)
					names.push(statement.name.text);
		}
		return names;
	} catch {
		return [];
	}
};

export const normalizeTypeImports = (types: string[]): string[] => {
	const names = new Set<string>();
	const source = ts.createSourceFile(
		'Types.ts',
		types.map((type, index) => 'type T' + index + ' = ' + type + ';').join('\n'),
		ts.ScriptTarget.Latest,
		true
	);
	const visit = (node: ts.Node): void => {
		// Collect domain type references, excluding built-in generics and primitive keywords.
		if (
			ts.isTypeReferenceNode(node) &&
			ts.isIdentifier(node.typeName) &&
			![
				'Partial',
				'Required',
				'Readonly',
				'Pick',
				'Omit',
				'Record',
				'Array',
				'ReadonlyArray',
				'Promise',
				'Date',
				'File',
				'Blob',
				'FormData',
				'ArrayBuffer',
				'Map',
				'Set',
				'Exclude',
				'Extract',
				'NonNullable'
			].includes(node.typeName.text)
		)
			names.add(node.typeName.text);
		ts.forEachChild(node, visit);
	};
	visit(source);
	return [...names];
};
