import { domainExports } from './DomainExports.js';
import ts from 'typescript';
import { parseSource } from '../utils/fileChanges.js';
import { getRepositoryMeta } from '../generate/repository/RepositoryNames.js';
import { parseProviderInfo, parseRepositoryInterfaceMethods } from '../generate/presenter/PresenterSource.js';
import type { PresenterMode } from '../generate/presenter/PresenterTemplates.js';

export type Options = {
	context?: string;
	aggregate?: string;
	repository?: string;
	boundary?: string;
	scope?: string;
	presenter?: string;
	command?: string;
	mode?: PresenterMode;
	validators?: boolean;
	datasource?: string;
	methods?: string;
	json?: boolean;
	dryRun?: boolean;
	yes?: boolean;
};
export const exported = (node: ts.DeclarationStatement) =>
	ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
export const publicMethods = (node: ts.ClassDeclaration) =>
	node.members
		.filter(ts.isMethodDeclaration)
		.filter(
			(m) =>
				m.body &&
				ts.isIdentifier(m.name) &&
				!m.modifiers?.some((t) =>
					[ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword, ts.SyntaxKind.StaticKeyword].includes(t.kind)
				)
		);
const compact = (text: string) => ts.createPrinter({ removeComments: true }).printFile(parseSource('Compare.ts', 'type T = ' + text));
export const inspect = (files: Map<string, string>, opts: Options) => {
	const rows = new Map<
		string,
		{ context: string; aggregate: string; name: string; port?: string; repository?: string; useCases?: string }
	>();
	const wanted = opts.repository ? getRepositoryMeta(opts.repository.replace(/^I(?=[A-Z]\w*Repository$)/, '')).className : undefined;
	const presenters: string[] = [],
		validators: string[] = [],
		commands: string[] = [];
	for (const file of [...files.keys()].sort()) {
		if (/^src\/app\/Presentation\/[^/]+\/Scopes\//.test(file)) {
			if (file.endsWith('Presenter.ts')) presenters.push(file);
			if (file.endsWith('Validator.ts')) validators.push(file);
		}
		const match = file.match(/^src\/app\/Contexts\/(\w+)\/(\w+)\/(.+)\.ts$/);
		if (!match) continue;
		const context = match[1]!,
			aggregate = match[2]!,
			part = match[3]!;
		if (context === 'SharedKernel' || (opts.context && opts.context !== context) || (opts.aggregate && opts.aggregate !== aggregate))
			continue;
		if (part.startsWith('Domain/DTO/Commands/') && !part.endsWith('/index')) commands.push(file);
		const kind = part.match(/^(Domain\/Ports|Infrastructure\/Repositories|Application\/UseCases)\/([A-Z]\w*)(Repository|UseCases)$/);
		if (!kind) continue;
		const key = kind[1] === 'Domain/Ports' ? 'port' : kind[1] === 'Application/UseCases' ? 'useCases' : 'repository';
		if ((key === 'useCases') !== (kind[3] === 'UseCases')) continue;
		const name = kind[2] + 'Repository';
		if (wanted && wanted !== name) continue;
		const id = [context, aggregate, name].join('/');
		const row = rows.get(id) ?? { context, aggregate, name };
		row[key] = file;
		rows.set(id, row);
	}
	const links = new Map<string, { file: string; names: Set<string> }[]>();
	for (const file of presenters) {
		const source = parseSource(file, files.get(file)!);
		for (const statement of source.statements) {
			if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
			const match = statement.moduleSpecifier.text.match(/^#contexts\/(\w+)\/(\w+)\/Application\/UseCases\/(\w+)UseCases$/);
			if (!match) continue;
			const key = [match[1], match[2], match[3] + 'Repository'].join('/');
			const cls = source.statements.filter(ts.isClassDeclaration).find((n) => file.endsWith('/' + n.name?.text + '.ts'));
			if (!cls) continue;
			const entries = links.get(key) ?? [];
			entries.push({ file, names: new Set(publicMethods(cls).map((m) => m.name.getText())) });
			links.set(key, entries);
		}
	}
	const exportsByRoot = new Map<string, ReturnType<typeof domainExports>>();
	const repositories = [...rows.values()].map((row) => {
		const meta = getRepositoryMeta(row.name);
		const port = row.port ? parseSource(row.port, files.get(row.port)!) : undefined;
		const contract = port?.statements
			.filter(ts.isInterfaceDeclaration)
			.find((n) => n.name.text === meta.repositoryInterfaceName && exported(n));
		const repo = row.repository ? parseSource(row.repository, files.get(row.repository)!) : undefined;
		const cls = repo?.statements.filter(ts.isClassDeclaration).find((n) => n.name?.text === row.name && exported(n));
		const methods = contract ? parseRepositoryInterfaceMethods(port!.text, meta.repositoryInterfaceName) : [];
		const linked = (links.get([row.context, row.aggregate, row.name].join('/')) ?? []).map(({ file, names }) => ({
			file,
			missingMethods: methods.filter((m) => !names.has(m.name)).map((m) => m.name)
		}));
		const implemented = cls ? publicMethods(cls) : [];
		const root = 'src/app/Contexts/' + row.context + '/' + row.aggregate + '/Domain';
		if (!exportsByRoot.has(root)) exportsByRoot.set(root, domainExports(files, root));
		const exports = exportsByRoot.get(root)!;
		const conflicts = exports.conflicts.map((name) => 'Ambiguous domain export: ' + name);
		if (port && port.statements.filter(ts.isInterfaceDeclaration).filter((n) => n.name.text === meta.repositoryInterfaceName).length > 1)
			conflicts.push('Merged interface requires manual review');
		if (port && !contract) conflicts.push('Expected exported interface ' + meta.repositoryInterfaceName);
		if (repo && !cls) conflicts.push('Expected exported class ' + row.name);
		if (
			contract &&
			(contract.heritageClauses ||
				contract.typeParameters ||
				contract.members.length !== methods.length ||
				new Set(methods.map((m) => m.name)).size !== methods.length ||
				contract.members.some(
					(m) =>
						!ts.isMethodSignature(m) ||
						m.questionToken ||
						m.typeParameters ||
						!m.type ||
						!ts.isTypeReferenceNode(m.type) ||
						m.type.typeName.getText() !== 'Promise' ||
						m.type.typeArguments?.length !== 1 ||
						m.parameters.some((p) => !p.type || p.dotDotDotToken || !ts.isIdentifier(p.name))
				))
		)
			conflicts.push('Expected simple Promise methods without overloads or inheritance');
		for (const method of methods) {
			const found = implemented.find((m) => m.name.getText() === method.name);
			if (!found) continue;
			if (
				found.parameters.length !== method.params.length ||
				found.parameters.some(
					(p, i) =>
						!p.type ||
						compact(p.type.getText()) !== compact(method.params[i]!.type) ||
						!!(p.questionToken || p.initializer) !== method.params[i]!.name.endsWith('?')
				) ||
				(found.type && compact(found.type.getText()) !== compact('Promise<' + method.responseType + '>'))
			)
				conflicts.push('Check signature: ' + method.name);
		}
		const composition = files.get('src/app/Contexts/' + row.context + '/Composition.ts');
		const services = composition
			? [...parseProviderInfo(composition).services].filter(([, v]) => v === meta.useCasesClassName).map(([k]) => k)
			: [];
		const names = implemented.map((m) => m.name.getText());
		const missingMethods = methods.filter((m) => !names.includes(m.name)).map((m) => m.name);
		const extraMethods = names.filter((name) => !methods.some((m) => m.name === name));
		return {
			...row,
			missingExports: exports.missing,
			presenters: linked,
			services,
			methods,
			missingMethods,
			extraMethods,
			conflicts,
			missing: [
				...(!row.port ? ['port'] : []),
				...(!row.repository ? ['repository'] : []),
				...(!row.useCases ? ['use-cases'] : []),
				...(!services.length ? ['composition'] : [])
			]
		};
	});
	return { repositories, commands, presenters, validators };
};
export type Row = ReturnType<typeof inspect>['repositories'][number];
