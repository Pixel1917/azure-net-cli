import { domainExports } from './DomainExports.js';
import { sources } from '../utils/projectSources.js';
import path from 'node:path';
import ts from 'typescript';
import { ensureDomainScaffold, getDomainTypes } from '../generate/domain/DomainStructure.js';
import { getAggregatePath } from '../utils/architecture.js';
import { current, applyChanges, parseSource } from '../utils/fileChanges.js';
import { scopePath } from '../generate/scope/generateScope.js';
import { planValidators } from '../generate/validator/generateValidator.js';
import { validatorRules } from '../generate/validator/validatorRules.js';
import { addRuntimeImports } from '../generate/validator/ValidatorSource.js';
import { updateRulesObject } from '../generate/validator/updateValidator.js';
import { createUseCasesForRepository } from '../generate/useCases/generateUseCases.js';
import { mergeComposition, assertHttpProvider } from '../generate/composition/CompositionEditor.js';
import { discover } from '../generate/composition/generateComposition.js';
import generatePresenter from '../generate/presenter/generatePresenter.js';
import { getRepositoryMeta } from '../generate/repository/RepositoryNames.js';
import { createPort, syncRepo, bindings } from './Repository.js';
import type { Options, Row } from './Inspect.js';

const barrels = async (context: string, aggregate: string) => {
	const types = await getDomainTypes(context, aggregate);
	await ensureDomainScaffold(
		context,
		aggregate,
		types.map((t) => t.layer + '/' + t.fileName)
	);
	const root = 'src/app/Contexts/' + context + '/' + aggregate + '/Domain';
	const { missing, conflicts } = domainExports(await sources(root), root);
	if (missing.length || conflicts.length) throw Error('Review domain exports in ' + root + ': ' + [...missing, ...conflicts].join(', '));
};
const validators = async (opts: Options) => {
	const { context, aggregate } = opts;
	if (!context || !aggregate) throw Error('Use --context and --aggregate for validators');
	const root = (await scopePath(opts))!;
	const types = new Map<string, string>();
	for (const t of await getDomainTypes(context, aggregate)) {
		if (t.layer !== 'DTO' || !t.fileName.startsWith('Commands/')) continue;
		if (opts.command && t.name !== opts.command && t.name !== 'I' + opts.command) continue;
		const name = t.name.replace(/^I(?=[A-Z])/, '') + 'Validator';
		if (types.has(name)) throw Error('Ambiguous command: ' + name);
		types.set(name, t.name);
	}
	if (!types.size) throw Error('No matching commands');
	await barrels(context, aggregate);
	const changes = await planValidators(root, context, aggregate, types);
	for (const [name, type] of types) {
		const file = path.join(root, 'Validators', name + '.ts');
		const original = await current(file);
		if (original === null) continue;
		const source = parseSource(file, original);
		const rulesMember = source.statements
			.filter(ts.isClassDeclaration)[0]
			?.members.filter(ts.isMethodDeclaration)
			.find((m) => m.name.getText() === 'rules');
		const body = rulesMember?.body?.statements;
		const result = body?.length === 1 && ts.isReturnStatement(body[0]!) ? body[0]!.expression : undefined;
		if (
			!result ||
			!ts.isObjectLiteralExpression(result) ||
			result.properties.some((p) => !ts.isPropertyAssignment(p) || ts.isComputedPropertyName(p.name))
		)
			throw Error('Custom rules need manual review: ' + file);
		const classes = source.statements.filter(ts.isClassDeclaration);
		const target = classes[0]?.heritageClauses?.[0]?.types[0]?.typeArguments?.[0]?.getText();
		if (
			classes.length !== 1 ||
			target !== type ||
			(result.properties.length > 0 &&
				!source.statements
					.filter(ts.isImportDeclaration)
					.some(
						(i) =>
							i.importClause?.namedBindings &&
							ts.isNamedImports(i.importClause.namedBindings) &&
							i.importClause.namedBindings.elements.some((s) => s.name.text === 'r' && s.propertyName?.text === 'rules')
					))
		)
			throw Error('Custom validator needs manual review: ' + file);
		const values = new Set<string>();
		const rules = validatorRules(type, path.join(getAggregatePath(context, aggregate), 'Domain'), [type], values, './index.js');
		let updated = updateRulesObject(original, [], rules);
		if (!updated) throw Error('Expected rules() to return an object: ' + file);
		if (updated !== original && values.size)
			updated = addRuntimeImports(source, updated, values, '#contexts/' + context + '/' + aggregate + '/Domain');
		changes.push({ file, original, updated });
	}
	await applyChanges(changes);
};

export const sync = async (part: string, rows: Row[], opts: Options) => {
	if (!['all', 'from-port', 'port', 'repository', 'composition', 'use-cases', 'validator', 'presenter'].includes(part))
		throw Error('Unknown sync target: ' + part);
	if ((opts.boundary || opts.scope || ['presenter', 'validator'].includes(part)) && (!opts.boundary || !opts.scope))
		throw Error('Provide --boundary and --scope');
	if (part === 'validator') return validators(opts);
	if (opts.boundary && new Set(rows.map((r) => r.name)).size !== rows.length)
		throw Error('Multiple repositories target the same presenter; select one aggregate.');
	if (!rows.length) throw Error('No matching repository or port');
	if (rows.length !== 1 && (opts.methods || opts.presenter || part === 'from-port' || part === 'port'))
		throw Error('Select one target with --context, --aggregate and --repository');
	if (part === 'from-port' && rows[0]!.repository) throw Error('Repository exists. Use sync repository.');
	if (opts.methods)
		for (const m of bindings(opts.methods))
			if (!rows[0]!.methods.some((method) => method.name === m.name)) throw Error('Unknown method: ' + m.name);
	for (const row of rows) {
		const { context, aggregate, name } = row;
		if (row.conflicts.length) throw Error(name + ': ' + row.conflicts.join(', '));
		if (part === 'port') return createPort(row);
		if (!row.port) throw Error('Missing port for ' + name + '. Review generate port first.');
		const full = part === 'all' || part === 'from-port';
		const meta = getRepositoryMeta(name);
		if (full || part === 'presenter') await barrels(context, aggregate);
		if (full || part === 'repository') await syncRepo(row, opts);
		if ((full || part === 'use-cases') && !row.useCases)
			await createUseCasesForRepository({ contextName: context, domainName: aggregate, repositoryName: name });
		if ((full || part === 'composition') && !row.services.length) {
			const registration = await discover(context, aggregate, meta.useCasesClassName);
			if (!registration) throw Error('Cannot infer wiring for ' + name);
			await assertHttpProvider(registration);
			const file = 'src/app/Contexts/' + context + '/Composition.ts';
			const original = await current(file);
			await applyChanges([{ file, original, updated: mergeComposition(original ?? '', registration) }]);
		}
		if (part === 'presenter' || (full && opts.boundary)) {
			if (row.services.length > 1) throw Error('Ambiguous services for ' + name);
			if (!full && (!row.services.length || !row.useCases || !row.repository || row.missingMethods.length))
				throw Error('Synchronize repository, use cases and composition first');
			const presenterName = (opts.presenter ?? meta.baseName).replace(/Presenter$/, '') + 'Presenter';
			const file = path.join((await scopePath(opts))!, presenterName + '.ts');
			if ((await current(file)) !== null && !row.presenters.some((p) => path.resolve(p.file) === path.resolve(file)))
				throw Error('Cannot verify presenter ownership: ' + file);
			await generatePresenter({
				contextName: context,
				aggregateName: aggregate,
				useCasesName: meta.useCasesClassName,
				presenterName,
				boundary: opts.boundary,
				scope: opts.scope,
				mode: opts.mode ?? 'actions',
				validators: !!opts.validators,
				all: true,
				add: (await current(file)) !== null
			});
			if (process.exitCode || (await current(file)) === null) throw Error('Cannot generate ' + presenterName);
		}
	}
};
