import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { applyChanges, parseSource } from '../../utils/fileChanges.js';
import { existsFile } from '../../utils/coreArtifacts.js';
import { ensureDomainScaffold, getDomainTypes } from '../domain/DomainStructure.js';
import type { domainArtifact, DomainType } from '../domain/DomainNames.js';
import {
	getRepositoryMeta,
	resolveDomainRootPath,
	resolveRepositoriesPath,
	resolveUseCasesPath,
	selectRepository,
	type RepositorySelection
} from './RepositoryNames.js';
import { buildRepositoryMethodCode, methodSignature, parseMethod, type MethodInput, type RepositoryMethod } from './RepositoryMethods.js';
import { promptMethod } from './RepositoryPrompts.js';
import { methodTypes } from './RepositoryTemplates.js';

export const edit = async (
	file: string,
	name: string,
	port: boolean,
	method: RepositoryMethod,
	types: DomainType[],
	domain: string,
	alias: string
) => {
	const original = await fs.readFile(file, 'utf8');
	const source = parseSource(file, original);
	const node = source.statements.find(
		(s) => (port ? ts.isInterfaceDeclaration(s) : ts.isClassDeclaration(s)) && 'name' in s && (s as ts.ClassDeclaration).name?.text === name
	);
	if (!node || !(ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node))) throw new Error('Cannot locate ' + name);
	if (node.members.some((m) => m.name?.getText(source).replace(/['"[\]]/g, '') === method.name))
		throw new Error('Method already exists: ' + method.name);
	const imports = source.statements.filter(ts.isImportDeclaration);
	const lines: string[] = [];
	for (const type of types) {
		const target = type.layer + '/' + type.fileName;
		const relative = path.relative(path.dirname(file), path.join(domain, target)).split(path.sep).join('/');
		const spec = port ? (relative.startsWith('.') ? relative : './' + relative) : alias + '/' + target;
		let found = false;
		for (const i of imports) {
			const bindings = i.importClause?.namedBindings;
			if (i.importClause?.name?.text === type.name || (bindings && ts.isNamespaceImport(bindings) && bindings.name.text === type.name))
				throw new Error('Import collision: ' + type.name);
			if (!bindings || !ts.isNamedImports(bindings)) continue;
			for (const item of bindings.elements) {
				if (item.name.text !== type.name) continue;
				const from = i.moduleSpecifier.getText(source).slice(1, -1).replace(/\.js$/, '');
				const resolved = from.startsWith('.') ? path.resolve(path.dirname(file), from) : from;
				if ((item.propertyName ?? item.name).text !== type.name || ![alias + '/' + target, path.resolve(domain, target)].includes(resolved))
					throw new Error('Import collision: ' + type.name);
				found = true;
			}
		}
		if (
			source.statements.some(
				(s) =>
					(ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isClassDeclaration(s) || ts.isEnumDeclaration(s)) &&
					s.name?.text === type.name
			)
		)
			throw new Error('Declaration collision: ' + type.name);
		if (!found) lines.push(`import type { ${type.name} } from '${spec}';`);
	}
	const end = node.end - 1;
	const code = port ? methodSignature(method) : buildRepositoryMethodCode(method);
	const pos = imports.at(-1)?.end ?? 0;
	let updated = original.slice(0, end) + '\n' + code + '\n' + original.slice(end);
	if (lines.length) updated = updated.slice(0, pos) + '\n' + lines.join('\n') + '\n' + updated.slice(pos);
	return { file, original, updated };
};

export default async function generateRepositoryMethod(options: RepositorySelection & { method?: MethodInput } = {}) {
	const target = await selectRepository(options);
	if (!target) return;
	const { contextName, domainName, repositoryName } = target;
	const meta = getRepositoryMeta(repositoryName);
	const types = await getDomainTypes(contextName, domainName);
	const ports = types.filter((t) => t.name === meta.repositoryInterfaceName && t.layer === 'Ports');
	if (ports.length !== 1) throw new Error('Expected one port for ' + repositoryName);
	const pending: ReturnType<typeof domainArtifact>[] = [];
	const method = options.method ? parseMethod(options.method) : await promptMethod(types, pending);
	if (!method) return;
	const domain = resolveDomainRootPath(contextName, domainName);
	const alias = '#contexts/' + contextName + '/' + domainName + '/Domain';
	const used = methodTypes([method], types);
	const changes = pending.map((t) => ({ file: path.join(domain, t.layer, t.fileName + '.ts'), original: null, updated: t.content }));
	const repository = await edit(
		path.join(resolveRepositoriesPath(contextName, domainName), repositoryName + '.ts'),
		repositoryName,
		false,
		method,
		used,
		domain,
		alias
	);
	const port = await edit(
		path.join(domain, 'Ports', ports[0]!.fileName + '.ts'),
		meta.repositoryInterfaceName,
		true,
		method,
		used,
		domain,
		alias
	);
	const useCases = path.join(resolveUseCasesPath(contextName, domainName), meta.useCasesClassName + '.ts');
	if (
		(await existsFile(useCases)) &&
		!(await fs.readFile(useCases, 'utf8')).includes('ClassMirror.of<' + meta.repositoryInterfaceName + '>')
	)
		console.warn('Custom or legacy UseCases left unchanged. Expose ' + method.name + ' manually if needed.');
	await applyChanges([...changes, repository, port]);
	if (pending.length)
		await ensureDomainScaffold(
			contextName,
			domainName,
			pending.map((t) => t.layer + '/' + t.fileName)
		);
	console.log('Added ' + method.name + ' to ' + repositoryName + ' and its port.');
}
