import ts from 'typescript';
import path from 'node:path';
import fs from 'node:fs/promises';
import type { DomainType } from '../domain/DomainNames.js';
import { getDomainTypes, ensureDomainScaffold } from '../domain/DomainStructure.js';
import { writeIfNotExists } from '../../utils/fileUtils.js';
import { resolveDomainRootPath, type RepositoryMeta, type DatasourceInfo } from './RepositoryNames.js';
import { type RepositoryMethod, buildRepositoryMethodCode, methodSignature } from './RepositoryMethods.js';
const toTypeFileName = (typeName: string): string => String(typeName ?? '').replace(/^I(?=[A-Z])/, '') || 'Type';

const builtins = new Set([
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
	'FormData',
	'Blob',
	'ArrayBuffer',
	'Map',
	'Set',
	'Exclude',
	'Extract',
	'NonNullable'
]);
export const methodTypes = (methods: RepositoryMethod[], types: DomainType[]) => {
	const used = new Map<string, DomainType>();
	const visit = (node: ts.Node) => {
		if (ts.isTypeReferenceNode(node)) {
			const id = node.typeName.getText();
			const matches = types.filter((t) => t.name === id);
			if (matches.length > 1) throw new Error('Ambiguous domain type: ' + id);
			if (matches[0]) used.set(id, matches[0]);
			else if (!builtins.has(id)) throw new Error('Missing domain type: ' + id);
		}
		ts.forEachChild(node, visit);
	};
	const expressions = methods.flatMap((m) => [m.response.type, m.bodyType?.name, m.queryType?.name]).filter(Boolean);
	visit(
		ts.createSourceFile(
			'Types.ts',
			expressions.map((expr, i) => 'type T' + i + ' = ' + expr + ';').join('\n'),
			ts.ScriptTarget.Latest,
			true
		)
	);
	return [...used.values()];
};
export const buildRepositoryContent = ({
	meta,
	contextAlias,
	domainName,
	datasource,
	domainTypes = [],
	methods
}: {
	meta: RepositoryMeta;
	contextAlias: string;
	domainName: string;
	domainTypes?: DomainType[];
	datasource: DatasourceInfo;
	methods: RepositoryMethod[];
}): string => {
	const aggregateAlias = contextAlias + '/' + domainName;
	const importLines = [
		`import type { ${meta.repositoryInterfaceName} } from '${aggregateAlias}/Domain/Ports/${toTypeFileName(meta.repositoryInterfaceName)}';`
	];
	for (const type of methodTypes(methods, domainTypes))
		importLines.push(`import type { ${type.name} } from '${aggregateAlias}/Domain/${type.layer}/${type.fileName}';`);
	const methodsCode = methods.map((method) => buildRepositoryMethodCode(method)).join('\n\n');
	const typeImportLine = importLines.join('\n') + '\n';

	return `import type { ${datasource.interfaceName ?? 'I' + datasource.name} } from '${datasource.importPath}';
${typeImportLine}
export class ${meta.className} implements ${meta.repositoryInterfaceName} {
\tconstructor(private readonly datasource: ${datasource.interfaceName ?? 'I' + datasource.name}) {}

${methodsCode ? `${methodsCode}\n` : ''}
}
`;
};

export const writeRepositoryInterface = async ({
	contextName,
	domainName,
	meta,
	methods,
	domainFiles = [],
	domainTypes
}: {
	domainFiles?: string[];
	domainTypes?: DomainType[];
	contextName: string;
	domainName: string;
	meta: RepositoryMeta;
	methods: RepositoryMethod[];
}): Promise<boolean> => {
	const domainPath = resolveDomainRootPath(contextName, domainName);
	const portsPath = path.join(domainPath, 'Ports');
	await fs.mkdir(portsPath, { recursive: true });

	const types = domainTypes ?? (await getDomainTypes(contextName, domainName));
	const imports: string[] = [];
	for (const type of methodTypes(methods, types)) {
		if (type.name === meta.repositoryInterfaceName) continue;
		const source = type.layer === 'Ports' ? './' : '../' + type.layer + '/';
		imports.push(`import type { ${type.name} } from '${source}${type.fileName}';`);
	}
	const signatures = methods.map(methodSignature).join('\n');

	const content = `${imports.join('\n')}${imports.length ? '\n\n' : ''}export interface ${meta.repositoryInterfaceName} {\n${signatures ? `${signatures}\n` : ''}}\n`;
	const created = await writeIfNotExists(path.join(portsPath, `${toTypeFileName(meta.repositoryInterfaceName)}.ts`), content);
	if (!created) return false;
	await ensureDomainScaffold(contextName, domainName, [...domainFiles, 'Ports/' + toTypeFileName(meta.repositoryInterfaceName)]);
	return true;
};
