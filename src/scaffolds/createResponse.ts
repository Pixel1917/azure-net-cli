import path from 'node:path';
import prompts from 'prompts';
import ts from 'typescript';
import { writeIfNotExists } from '../utils/fileUtils.js';
import { normalizePascalName } from '../utils/architecture.js';
import { httpSourcePath, selectHttpSource } from '../utils/httpSources.js';
import { assertArtifactName, exportArtifacts, namedExport, readSource } from '../utils/coreArtifacts.js';

const template = (name: string, wrapped: boolean) => `import { BaseResponse } from '@azure-net/kit/infra';

${
	wrapped
		? `export interface I${name}<TData, TMeta = unknown> {
	data: TData;
	meta?: TMeta;
}

export class ${name}<TData, TMeta = unknown> extends BaseResponse<TData, TMeta, I${name}<TData, TMeta>> {
	protected unwrapData(response: I${name}<TData, TMeta>) {
		return response.data;
	}

	protected unwrapMeta(response: I${name}<TData, TMeta>) {
		return response.meta;
	}
}`
		: `export class ${name}<TData> extends BaseResponse<TData> {}`
}
`;

const checkName = (name: string) => assertArtifactName(name, ['BaseResponse', 'HttpResponse']);

export const buildResponse = (name: string, wrapped: boolean) => {
	checkName(name);
	return { name, content: template(name, wrapped), contract: { name, count: wrapped ? 2 : 1, rawCount: wrapped ? 2 : 0 } };
};
export const promptResponse = async (source: string) => {
	const { raw } = await prompts({
		type: 'text',
		name: 'raw',
		message: 'Response class name:',
		initial: source.replace(/Datasource$/, '') + 'Response'
	});
	if (raw === undefined) return;
	const normalized = normalizePascalName(raw);
	const name = normalized.endsWith('Response') ? normalized : normalized + 'Response';
	checkName(name);
	const { wrapped } = await prompts({
		type: 'confirm',
		name: 'wrapped',
		message: 'Use a backend response wrapper with data and meta?',
		initial: true
	});
	if (wrapped !== undefined) return buildResponse(name, wrapped);
};

export const saveResponse = async (root: string, response: { name: string; content: string }) => {
	await writeIfNotExists(path.join(root, response.name + '.ts'), response.content);
	await exportArtifacts(root, response.name);
};

export const responseContract = async (root: string, name: string) => {
	checkName(name);
	const source = await readSource(path.join(root, name + '.ts'));
	const response = source.statements.find((s) => namedExport(s) === name);
	const wrapper = source.statements.find((s) => namedExport(s) === 'I' + name);
	const arity = (node: ts.ClassDeclaration | ts.InterfaceDeclaration | ts.TypeAliasDeclaration) => {
		const params = node.typeParameters;
		if (!params || params.length > 2 || params.some((p) => p.constraint))
			throw new Error('Expected one or two unconstrained type parameters in ' + name + '.ts');
		return params.length;
	};
	if (!response || !ts.isClassDeclaration(response) || response.modifiers?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword))
		throw new Error('Expected an exported concrete class ' + name + ' in ' + name + '.ts');
	if (wrapper && !ts.isInterfaceDeclaration(wrapper) && !ts.isTypeAliasDeclaration(wrapper))
		throw new Error('Expected a type or interface I' + name);
	const count = arity(response);
	const rawCount = wrapper ? arity(wrapper) : 0;
	if (rawCount > count) throw new Error('Incompatible response and wrapper parameters in ' + name + '.ts');
	return { name, count, rawCount };
};

export default async function createResponse(sourceName?: string): Promise<void> {
	const source = sourceName ?? (await selectHttpSource());
	if (!source) return;
	const response = await promptResponse(source);
	if (response) await saveResponse(httpSourcePath(source), response);
}
