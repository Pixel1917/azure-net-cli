import prompts from 'prompts';
import { resolveConfig } from '../../config/resolveConfig.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import {
	getAggregatePath,
	getPresentationPath,
	getPresentationImportPath,
	normalizePascalName,
	ensureAggregateStructure,
	selectWorkspace,
	selectScope
} from '../../utils/architecture.js';
import { writeIfNotExists } from '../../utils/fileUtils.js';
import { buildRepositoryContent, writeRepositoryInterface, methodTypes } from '../repository/RepositoryTemplates.js';
import { getRepositoryMeta, resolveRepositoriesPath, selectDatasource, resolveDatasource } from '../repository/RepositoryNames.js';
import { parseMethod, validateExpression as validType, type MethodInput as FeatureMethod } from '../repository/RepositoryMethods.js';
import { createUseCasesForRepository } from '../useCases/generateUseCases.js';
import { selectContext, selectAggregate } from '../../utils/architecture.js';
import { planComposition, printApplicationProviderWiring } from '../composition/CompositionEditor.js';
import { dtoFileName, getDomainTypes } from '../domain/DomainStructure.js';
import { existsFile } from '../../utils/coreArtifacts.js';
import { planBinding } from '../scope/ScopeEditor.js';
import generatePresenter from '../presenter/generatePresenter.js';
import { getBaseValidators } from '../validator/ValidatorTemplates.js';
import { presenterMode, type PresenterMode } from '../presenter/PresenterTemplates.js';
export interface FeatureType {
	name: string;
	layer: 'Resources' | 'DTO';
	fields: Record<string, string>;
}
export interface FeatureOptions {
	spec?: string;
	crud?: boolean;
	context?: string;
	aggregate?: string;
	name?: string;
	route?: string;
	datasource?: string;
	methods?: FeatureMethod[] | string;
	types?: FeatureType[];
	boundary?: string;
	scope?: string;
	presenter?: boolean;
	composition?: boolean;
	validators?: boolean;
	mode?: PresenterMode;
	idType?: 'string' | 'number';
}
export function crudMethods(name: string, route: string, idType: 'string' | 'number' = 'string'): FeatureMethod[] {
	return [
		{ name: 'collection', httpMethod: 'get', route, response: `I${name}Resource[]`, query: `I${name}CollectionQuery` },
		{ name: 'resource', httpMethod: 'get', route, response: `I${name}Resource`, pathParam: idType },
		{ name: 'create', httpMethod: 'post', route, response: `I${name}Resource`, body: `ICreate${name}Command` },
		{ name: 'update', httpMethod: 'put', route, response: `I${name}Resource`, pathParam: idType, body: `IUpdate${name}Command` },
		{ name: 'destroy', httpMethod: 'delete', route, response: 'void', pathParam: idType }
	];
}

export async function generateFeature(options: FeatureOptions = {}, constraints?: Record<string, string[]>): Promise<void> {
	const fromFile = options.spec ? JSON.parse(await fs.readFile(path.resolve(options.spec), 'utf8')) : {};
	if (!fromFile || typeof fromFile !== 'object' || Array.isArray(fromFile)) throw new Error('Feature spec must be an object.');
	const settings: FeatureOptions = { ...fromFile, ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) };
	const mode = presenterMode(settings.mode);
	if (settings.idType !== undefined && settings.idType !== 'string' && settings.idType !== 'number')
		throw new Error('idType must be string or number.');
	for (const key of ['composition', 'presenter', 'validators', 'crud'] as const)
		if (settings[key] !== undefined && typeof settings[key] !== 'boolean') throw new Error(key + ' must be boolean.');
	if (settings.types !== undefined && !Array.isArray(settings.types)) throw new Error('types must be an array.');
	if (settings.crud && settings.methods !== undefined) throw new Error('Choose CRUD or custom methods, not both.');
	const rawContext = settings.context ?? (await selectContext('Select context for feature:'));
	if (!rawContext) return;
	const context = normalizePascalName(rawContext);
	if (context === 'SharedKernel') throw new Error('SharedKernel contains shared contracts, not generated aggregates.');
	const rawAggregate = settings.aggregate ?? (await selectAggregate(context));
	if (!rawAggregate) return;
	const aggregate = normalizePascalName(rawAggregate);
	const name = normalizePascalName(settings.name ?? aggregate);
	const route = settings.route ?? '/' + name.charAt(0).toLowerCase() + name.slice(1);
	let rawMethods = typeof settings.methods === 'string' ? JSON.parse(settings.methods) : settings.methods;
	if (!rawMethods)
		rawMethods = settings.crud
			? crudMethods(name, route, settings.idType)
			: [{ name: 'resource', httpMethod: 'get', route, response: `I${name}Resource` }];
	if (!Array.isArray(rawMethods) || !rawMethods.length) throw new Error('methods must be a non-empty array.');
	const names = new Set<string>();
	const methods = rawMethods.map((input: FeatureMethod) => {
		const method = parseMethod(input);
		if (names.has(method.name)) throw new Error('Invalid/duplicate method name.');
		names.add(method.name);
		return method;
	});
	const datasource = settings.datasource ? await resolveDatasource(settings.datasource) : await selectDatasource();
	if (!datasource) return;
	const meta = getRepositoryMeta(name);
	const repositoryFile = path.join(resolveRepositoriesPath(context, aggregate), meta.className + '.ts');
	for (const file of [
		repositoryFile,
		path.join(getAggregatePath(context, aggregate), 'Domain/Ports', meta.baseName + 'Repository.ts'),
		path.join(getAggregatePath(context, aggregate), 'Application/UseCases', meta.useCasesClassName + '.ts')
	]) {
		if (
			await fs.access(file).then(
				() => true,
				() => false
			)
		)
			throw new Error('Refusing to overwrite existing aggregate file: ' + file);
	}
	const types: FeatureType[] = settings.types ?? [
		{ name: `I${name}Resource`, layer: 'Resources', fields: {} },
		...(settings.crud
			? [
					{ name: `I${name}CollectionQuery`, layer: 'DTO' as const, fields: {} },
					{ name: `ICreate${name}Command`, layer: 'DTO' as const, fields: {} },
					{ name: `IUpdate${name}Command`, layer: 'DTO' as const, fields: {} }
				]
			: [])
	];
	const declarations = new Set<string>();
	for (const type of types) {
		if (
			!type ||
			typeof type.name !== 'string' ||
			!/^I[A-Z][A-Za-z0-9]*$/.test(type.name) ||
			!['Resources', 'DTO'].includes(type.layer) ||
			(type.layer === 'Resources' && !type.name.endsWith('Resource')) ||
			declarations.has(type.name)
		)
			throw new Error('Type declarations must be unique I-prefixed DTO/resource interfaces; resources end in Resource.');
		declarations.add(type.name);
		if (!type.fields || typeof type.fields !== 'object' || Array.isArray(type.fields)) throw new Error('fields must be an object.');
		for (const [key, value] of Object.entries(type.fields)) {
			if (!/^[A-Za-z][A-Za-z0-9_]*\??$/.test(key)) throw new Error('Invalid field: ' + key);
			validType(value);
		}
	}
	// Reject unresolved domain references before writing any generated source.
	const existingTypes = await getDomainTypes(context, aggregate);
	const plannedTypes = types.map((t) => ({
		...t,
		fileName:
			existingTypes.find((existing) => existing.name === t.name && existing.layer === t.layer)?.fileName ??
			(t.layer === 'DTO'
				? dtoFileName(t.name, t.name.endsWith('Query') || methods.some((method) => method.queryType?.name === t.name))
				: t.name.slice(1))
	}));
	for (const t of plannedTypes) {
		const existing = existingTypes.find((item) => item.name === t.name);
		if (existing && existing.layer !== t.layer) throw new Error('Conflicting domain type: ' + t.name);
		if (!existing && (await existsFile(path.join(getAggregatePath(context, aggregate), 'Domain', t.layer, t.fileName + '.ts'))))
			throw new Error('Conflicting domain file: ' + t.fileName);
	}
	const allTypes = [...existingTypes, ...plannedTypes.filter((t) => !existingTypes.some((e) => e.name === t.name))];
	if (allTypes.some((t) => t.name === meta.repositoryInterfaceName))
		throw new Error('Conflicting repository interface: ' + meta.repositoryInterfaceName);
	const known = new Set(allTypes.map((t) => t.name));
	const expressions = [
		...methods.flatMap((m) => [m.response.type, m.queryType?.name, m.bodyType?.name]),
		...types.flatMap((t) => Object.values(t.fields))
	];
	for (const expression of expressions) {
		if (!expression) continue;
		const source = ts.createSourceFile('Types.ts', `type Check = ${expression};`, ts.ScriptTarget.Latest, true);
		const visit = (node: ts.Node) => {
			if (
				ts.isTypeReferenceNode(node) &&
				ts.isIdentifier(node.typeName) &&
				/^I[A-Z]/.test(node.typeName.text) &&
				!known.has(node.typeName.text)
			)
				throw new Error('Missing interface declaration: ' + node.typeName.text);
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	methodTypes(methods, allTypes);
	const automatic =
		settings.composition ??
		(await prompts({ type: 'confirm', name: 'automatic', message: 'Wire Composition.ts automatically?', initial: true })).automatic;
	if (automatic === undefined) return;
	const applyComposition = automatic
		? await planComposition({ context, aggregate, repository: meta.className, datasource: datasource.name })
		: undefined;
	if (
		automatic &&
		settings.presenter !== false &&
		settings.validators &&
		methods.some((m) => m.bodyType && m.bodyType.name !== 'FormData')
	) {
		const { defaultValidator } = await resolveConfig();
		if (!(await getBaseValidators()).includes(defaultValidator))
			throw new Error('Missing default validator ' + defaultValidator + '. Run azure-net core validator first.');
	}
	let workspace = settings.boundary
		? {
				name: normalizePascalName(settings.boundary),
				path: getPresentationPath(settings.boundary),
				alias: getPresentationImportPath(settings.boundary)
			}
		: undefined;
	let scope = settings.scope ? normalizePascalName(settings.scope) : undefined;
	if (automatic && settings.presenter !== false) {
		workspace ??= (await selectWorkspace(false)) ?? undefined;
		if (!workspace) return;
		scope ??= (await selectScope(workspace, false)) ?? undefined;
		if (!scope) return;
		const root = path.join(workspace.path, 'Scopes', scope);
		const presenter = name + 'Presenter';
		if (await existsFile(path.join(root, presenter + '.ts'))) throw new Error('Presenter already exists: ' + presenter);
		await planBinding(root, context, presenter, meta.useCasesClassName);
	}
	await ensureAggregateStructure(context, aggregate);
	for (const type of plannedTypes) {
		const referenced = new Set<string>();
		for (const expression of Object.values(type.fields)) {
			const source = ts.createSourceFile('Fields.ts', 'type Check = ' + expression + ';', ts.ScriptTarget.Latest, true);
			const visit = (node: ts.Node) => {
				if (
					ts.isTypeReferenceNode(node) &&
					ts.isIdentifier(node.typeName) &&
					node.typeName.text !== type.name &&
					known.has(node.typeName.text)
				)
					referenced.add(node.typeName.text);
				ts.forEachChild(node, visit);
			};
			visit(source);
		}
		const imports = [...referenced]
			.map((name) => {
				const target = allTypes.find((t) => t.name === name)!;
				const relative = path.posix.relative(path.posix.dirname(`${type.layer}/${type.fileName}`), `${target.layer}/${target.fileName}`);
				return `import type { ${name} } from '${relative.startsWith('.') ? relative : './' + relative}';`;
			})
			.join('\n');
		const fields = Object.entries(type.fields)
			.map(([key, value]) => ` ${key}: ${value};`)
			.join('\n');
		await writeIfNotExists(
			path.join(getAggregatePath(context, aggregate), 'Domain', type.layer, type.fileName + '.ts'),
			`${imports}${imports ? '\n\n' : ''}export interface ${type.name} {\n${fields}\n}\n`
		);
	}
	const created = await writeRepositoryInterface({
		contextName: context,
		domainName: aggregate,
		meta,
		methods,
		domainTypes: allTypes,
		domainFiles: plannedTypes.map((t) => t.layer + '/' + t.fileName)
	});
	if (!created) throw new Error('Repository interface already exists: ' + meta.repositoryInterfaceName);
	await writeIfNotExists(
		repositoryFile,
		buildRepositoryContent({
			meta,
			contextAlias: '#contexts/' + context,
			domainName: aggregate,
			datasource,
			methods,
			domainTypes: allTypes
		})
	);
	await createUseCasesForRepository({
		contextName: context,
		domainName: aggregate,
		repositoryName: meta.className
	});
	if (applyComposition) await applyComposition();
	else {
		printApplicationProviderWiring(context, meta.className, datasource.name, aggregate);
		if (settings.composition === false || settings.presenter === false) return;
		const { ready } = await prompts({
			type: 'confirm',
			name: 'ready',
			message: 'Composition wired manually? Continue to presenter?',
			initial: false
		});
		if (!ready) return;
	}
	if (settings.presenter === false) return;
	await generatePresenter({
		constraints,
		contextName: context,
		aggregateName: aggregate,
		useCasesName: meta.useCasesClassName,
		boundary: workspace?.name,
		mode,
		scope,
		presenterName: name + 'Presenter',
		validators: settings.validators ?? false
	});
}
export default generateFeature;
