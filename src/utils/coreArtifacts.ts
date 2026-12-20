import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { appendBarrelExports } from './fileUtils.js';
import { getApplicationCorePath } from './architecture.js';

export const validationPath = () => path.join(getApplicationCorePath(), 'Validation');

export const exportArtifacts = (root: string, ...names: string[]) =>
	appendBarrelExports(
		path.join(root, 'index.ts'),
		names.map((name) => './' + name)
	);

export const existsFile = async (file: string): Promise<boolean> => {
	try {
		return (await fs.stat(file)).isFile();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
		throw error;
	}
};

export const assertArtifactName = (name: string, conflicts: string[] = []) => {
	const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, name);
	const token = scanner.scan();
	if (
		!/^[a-zA-Z][a-zA-Z0-9]*$/.test(name) ||
		name.toLowerCase() === 'index' ||
		(token >= ts.SyntaxKind.FirstKeyword && token <= ts.SyntaxKind.LastFutureReservedWord) ||
		['await', 'arguments', 'eval', ...conflicts].includes(name)
	)
		throw new Error('Invalid or reserved artifact name: ' + name);
};

export const readSource = async (file: string) => ts.createSourceFile(file, await fs.readFile(file, 'utf8'), ts.ScriptTarget.Latest, true);

export const namedExport = (statement: ts.Statement) => {
	if (!(ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement))) return;
	if (
		statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
		!statement.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
	)
		return statement.name?.text;
};
