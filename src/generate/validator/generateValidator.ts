import path from 'node:path';
import ts from 'typescript';
import prompts from 'prompts';
import { resolveConfig } from '../../config/resolveConfig.js';
import { getAggregatePath, getContextImportPath, normalizePascalName, selectContext, selectAggregate } from '../../utils/architecture.js';
import { current, applyChanges, parseSource, type FileChange } from '../../utils/fileChanges.js';
import { scopePath, type ScopeOptions } from '../scope/generateScope.js';
import { getDomainTypes } from '../domain/DomainStructure.js';
import { getBaseValidators, normalizeTypeImports } from './ValidatorTemplates.js';
import { validatorRules } from './validatorRules.js';

export const planValidators = async (
	root: string,
	context: string,
	aggregate: string,
	types: Map<string, string>,
	constraints?: Record<string, string[]>
) => {
	const changes: FileChange[] = [];
	if (!types.size) return changes;
	const dir = path.join(root, 'Validators');
	const file = path.join(dir, 'index.ts');
	const original = await current(file);
	let updated = original ?? '';
	const domain = getContextImportPath(context) + '/' + aggregate + '/Domain';
	let base: string | undefined;
	for (const [name, type] of types) {
		const target = path.join(dir, name + '.ts');
		const existing = await current(target);
		if (existing !== null) {
			const source = parseSource(target, existing);
			const exported = source.statements.some(
				(s) =>
					ts.isClassDeclaration(s) &&
					s.name?.text === name &&
					s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
					!s.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
			);
			if (!exported) throw new Error('Expected exported validator ' + name + ' in ' + target);
			const expected = normalizeTypeImports([type]);
			for (const statement of source.statements) {
				if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
				const from = statement.moduleSpecifier.text;
				const bindings = statement.importClause?.namedBindings;
				if (
					from.startsWith('#contexts/') &&
					from !== domain &&
					!from.startsWith(domain + '/') &&
					bindings &&
					ts.isNamedImports(bindings) &&
					bindings.elements.some((item) => expected.includes(item.name.text))
				)
					throw new Error('Validator belongs to another domain: ' + target);
			}
		} else {
			if (!base) {
				base = (await resolveConfig()).defaultValidator;
				if (!(await getBaseValidators()).includes(base))
					throw new Error('Missing default validator ' + base + '. Run azure-net core validator first.');
			}
			const values = new Set<string>();
			const imports = normalizeTypeImports([type]);
			const rules = validatorRules(
				type,
				path.join(getAggregatePath(context, aggregate), 'Domain'),
				imports,
				values,
				'./index.js',
				constraints
			);
			const lines = [
				'import { ' + base + " } from '#applicationCore/Validation';",
				...(rules.includes('r.') ? ["import { rules as r } from '@azure-net/kit/validation';"] : [])
			];
			if (values.size) lines.push('import { ' + [...values].join(', ') + " } from '" + domain + "';");
			lines.push('', "import type { ValidationRules } from '@azure-net/kit/validation';");
			if (imports.length) lines.push('import type { ' + imports.join(', ') + " } from '" + domain + "';");
			lines.push(
				'',
				'export class ' + name + ' extends ' + base + '<' + type + '> {',
				'\tprotected rules(): ValidationRules<' + type + '> {',
				'\t\treturn ' + rules.replaceAll('\n', '\n\t\t') + ';',
				'\t}',
				'}',
				''
			);
			changes.push({ file: target, original: null, updated: lines.join('\n') });
		}
		const exposed = parseSource(file, updated).statements.some(
			(s) =>
				ts.isExportDeclaration(s) &&
				!s.isTypeOnly &&
				s.moduleSpecifier &&
				ts.isStringLiteral(s.moduleSpecifier) &&
				s.moduleSpecifier.text.replace(/\.js$/, '') === './' + name &&
				(!s.exportClause ||
					(ts.isNamedExports(s.exportClause) && s.exportClause.elements.some((e) => !e.isTypeOnly && e.name.text === name)))
		);
		if (!exposed) updated = updated.trimEnd() + (updated.trim() ? '\n' : '') + "export * from './" + name + "';\n";
	}
	changes.push({ file, original, updated });
	return changes;
};
export default async function generateValidator(options: ScopeOptions & { context?: string; aggregate?: string; command?: string }) {
	const context = options.context ? normalizePascalName(options.context) : await selectContext();
	if (!context) return;
	const aggregate = options.aggregate ? normalizePascalName(options.aggregate) : await selectAggregate(context);
	if (!aggregate) return;
	const commands = (await getDomainTypes(context, aggregate))
		.filter((t) => t.layer === 'DTO' && t.fileName.startsWith('Commands/'))
		.map((t) => t.name);
	if (!commands.length) throw new Error('No commands in Domain/DTO/Commands.');
	const selected =
		options.command ??
		(await prompts({ type: 'select', name: 'command', message: 'Command:', choices: commands.map((value) => ({ title: value, value })) }))
			.command;
	if (!selected) return;
	const type = commands.find((c) => c === selected) ?? commands.find((c) => c === 'I' + selected);
	if (!type) throw new Error('Unknown command: ' + selected);
	const root = await scopePath(options);
	if (!root) return;
	await applyChanges(await planValidators(root, context, aggregate, new Map([[type.replace(/^I(?=[A-Z])/, '') + 'Validator', type]])));
	console.log('Validator ready: ' + type);
}
