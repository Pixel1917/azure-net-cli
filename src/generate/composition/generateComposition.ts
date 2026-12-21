import fs from 'node:fs/promises';
import path from 'node:path';
import prompts from 'prompts';
import ts from 'typescript';
import { getContextPath, normalizePascalName, selectContext, SHARED_CONTEXT } from '../../utils/architecture.js';
import { applyChanges } from '../../utils/fileChanges.js';
import { existsFile, readSource } from '../../utils/coreArtifacts.js';
import { resolveRepositoriesPath, resolveUseCasesPath, getAvailableTsNames, resolveDatasource } from '../repository/RepositoryNames.js';
import { mergeComposition, assertHttpProvider, type CompositionRegistration } from './CompositionEditor.js';

const findClass = (source: ts.SourceFile, name: string) =>
	source.statements.find(
		(s): s is ts.ClassDeclaration =>
			ts.isClassDeclaration(s) && s.name?.text === name && !!s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
	);
export const discover = async (context: string, aggregate: string, name: string) => {
	const repository = name.replace(/UseCases$/, 'Repository');
	const file = path.join(resolveRepositoriesPath(context, aggregate), repository + '.ts');
	if (!(await existsFile(file))) return;
	const uc = await readSource(path.join(resolveUseCasesPath(context, aggregate), name + '.ts'));
	const cls = findClass(uc, name);
	if (!cls || cls.members.some(ts.isConstructorDeclaration)) return;
	const base = cls.heritageClauses?.[0]?.types[0]?.expression;
	if (
		!base ||
		!ts.isCallExpression(base) ||
		base.expression.getText(uc) !== 'ClassMirror.of' ||
		base.typeArguments?.[0]?.getText(uc) !== 'I' + repository
	)
		return;
	const source = await readSource(file);
	const repo = findClass(source, repository);
	const ctors = repo?.members.filter(ts.isConstructorDeclaration);
	if (ctors?.length !== 1 || ctors[0]!.parameters.length !== 1) return;
	const param = ctors[0]!.parameters[0]!;
	const type = param.type?.getText(source);
	if (!type || !/^I\w+Datasource$/.test(type) || param.dotDotDotToken) return;
	const datasource = type.slice(1);
	const info = await resolveDatasource(datasource);
	if (
		!source.statements.some(
			(s) =>
				ts.isImportDeclaration(s) &&
				ts.isStringLiteral(s.moduleSpecifier) &&
				s.moduleSpecifier.text === info.importPath &&
				s.importClause?.namedBindings &&
				ts.isNamedImports(s.importClause.namedBindings) &&
				s.importClause.namedBindings.elements.some((e) => e.name.text === type && !e.propertyName)
		)
	)
		return;
	return { context, aggregate, repository, datasource };
};

export default async function generateComposition(options: { context?: string; all?: boolean } = {}) {
	const raw = options.context ?? (await selectContext({ allowCreate: false }));
	if (!raw) return;
	const context = normalizePascalName(raw);
	if (context === SHARED_CONTEXT) throw new Error('SharedKernel does not have Composition.');
	const root = getContextPath(context);
	const file = path.join(root, 'Composition.ts');
	const original = (await existsFile(file)) ? await fs.readFile(file, 'utf8') : null;
	const candidates: CompositionRegistration[] = [];
	for (const entry of await fs.readdir(root, { withFileTypes: true })) {
		if (!entry.isDirectory() || !/^([A-Z][A-Za-z0-9]*)$/.test(entry.name)) continue;
		for (const name of (await getAvailableTsNames(resolveUseCasesPath(context, entry.name))).sort()) {
			if (!name.endsWith('UseCases')) continue;
			try {
				const item = await discover(context, entry.name, name);
				if (!item) throw new Error('Custom constructor or wiring.');
				await assertHttpProvider(item);
				if (mergeComposition(original ?? '', item) !== original) candidates.push(item);
			} catch (e) {
				console.warn(entry.name + '/' + name + ': manual registration required. ' + (e as Error).message);
			}
		}
	}
	if (!candidates.length) {
		console.log('No automatic registrations pending.');
		return;
	}
	const selected: CompositionRegistration[] | undefined = options.all
		? candidates
		: (
				await prompts({
					type: 'multiselect',
					name: 'selected',
					message: 'Register UseCases:',
					choices: candidates.map((value) => ({
						title: value.aggregate + '/' + value.repository.replace(/Repository$/, 'UseCases'),
						value,
						selected: true
					}))
				})
			).selected;
	if (!selected?.length) return;
	const updated = selected.reduce(mergeComposition, original ?? '');
	await applyChanges([{ file, original, updated }]);
	console.log('Registered ' + selected.length + ' services in ' + file);
}
