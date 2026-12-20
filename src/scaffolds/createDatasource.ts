import fs from 'node:fs/promises';
import path from 'node:path';
import prompts from 'prompts';
import { writeIfNotExists } from '../utils/fileUtils.js';
import { assertArtifactName, existsFile, exportArtifacts } from '../utils/coreArtifacts.js';
import { datasourceName, httpSourcePath, selectHttpSource } from '../utils/httpSources.js';
import { buildResponse, promptResponse, responseContract, saveResponse } from './createResponse.js';
import { registerDatasource } from './registerDatasource.js';

type Contract = Awaited<ReturnType<typeof responseContract>>;

const template = (className: string, { name, count, rawCount }: Contract) => {
	const parameters = count === 2 ? 'TData, TMeta = unknown' : 'TData';
	const args = count === 2 ? 'TData, TMeta' : 'TData';
	const raw = rawCount ? `I${name}<${rawCount === 2 ? args : 'TData'}>` : 'TData';
	const result = `${name}<${args}>`;
	const request = className.slice(0, -'Datasource'.length) + 'Request';
	const base = name === 'BaseResponse';
	return `import { HttpClient, QueryBuilder${base ? ', BaseResponse' : ''} } from '@azure-net/kit/infra';
${base ? '' : `import { ${name} } from './${name}';\n`}
import type { HttpOptions, HttpRequestCallback, IHttpDatasource, IHttpResponse } from '@azure-net/kit/infra';
${rawCount ? `import type { I${name} } from './${name}';\n` : ''}
type ${request}<${args}> = HttpRequestCallback<IHttpResponse<${raw}>>;

export interface I${className} extends IHttpDatasource {
	request<${parameters}>(callback: ${request}<${args}>): Promise<${result}>;
}

export class ${className} implements I${className} {
	readonly http: HttpClient;
	readonly query = new QueryBuilder();

	constructor(options: HttpOptions = {}) {
		this.http = new HttpClient(options);
	}

	async request<${parameters}>(callback: ${request}<${args}>) {
		return new ${result}(await callback(this));
	}
}
`;
};

const chooseResponse = async (root: string, source: string) => {
	let names: string[] = [];
	try {
		names = (await fs.readdir(root, { withFileTypes: true }))
			.filter((file) => file.isFile() && file.name.endsWith('Response.ts'))
			.map((file) => file.name.slice(0, -3))
			.sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}
	const { choice } = await prompts({
		type: 'select',
		name: 'choice',
		message: 'Response:',
		choices: [
			...names.map((name) => ({ title: name, value: name })),
			{ title: 'Create response', value: true },
			{ title: 'Use BaseResponse', value: false }
		]
	});
	if (choice === undefined) return;
	if (choice === false) return { contract: { name: 'BaseResponse', count: 1, rawCount: 0 } };
	if (choice === true) {
		const response = await promptResponse(source);
		if (!response) return;
		if (names.includes(response.name)) throw new Error('Response already exists. Select it from the list instead.');
		return { response, contract: response.contract };
	}
	if (!names.includes(choice)) throw new Error('Unknown response selected.');
	return { contract: await responseContract(root, choice) };
};

const configuredResponse = (source: string, wrapped: boolean) => {
	if (!wrapped) return { response: undefined, contract: { name: 'BaseResponse', count: 1, rawCount: 0 } };
	const response = buildResponse(source.replace(/Datasource$/, 'Response'), true);
	return { response, contract: response.contract };
};
export default async function createDatasource(options?: { name: string; customResponse?: boolean; prefixUrl?: string }): Promise<void> {
	const className = options ? datasourceName(options.name) : await selectHttpSource();
	if (!className) return;
	assertArtifactName(className, ['HttpDatasource', 'Datasource']);
	const root = httpSourcePath(className);
	const file = path.join(root, 'Datasource.ts');
	const existing = await existsFile(file);
	const selection = existing
		? undefined
		: options
			? configuredResponse(className, !!options.customResponse)
			: await chooseResponse(root, className);
	if (!existing && !selection) return;

	let provider = !!options;
	const hasProvider = await existsFile(path.join(root, 'HttpProvider.ts'));
	if (!hasProvider && !options) {
		const answer = await prompts({ type: 'confirm', name: 'provider', message: 'Create HttpProvider for this datasource?', initial: true });
		if (answer.provider === undefined) return;
		provider = answer.provider;
	}

	if (selection) {
		if (selection.response) await saveResponse(root, selection.response);
		await writeIfNotExists(file, template(className, selection.contract));
	}
	await exportArtifacts(root, 'Datasource', ...(hasProvider ? ['HttpProvider'] : []));
	if (provider && !hasProvider) await registerDatasource(className, options?.prefixUrl);
}
