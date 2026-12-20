import prompts from 'prompts';
import type { RepositoryMethod } from './PresenterSource.js';
import { normalizeTypeImports } from '../validator/ValidatorTemplates.js';
import type { ImportRequest } from '../scope/ScopeEditor.js';

const modes = ['actions', 'default', 'direct'] as const;
export type PresenterMode = (typeof modes)[number];
export const presenterMode = (mode: PresenterMode = 'actions') => {
	if (!modes.includes(mode)) throw new Error('Presenter mode must be actions, default or direct.');
	return mode;
};
export const selectMode = async (): Promise<PresenterMode | undefined> => {
	const { mode } = await prompts({
		type: 'select',
		name: 'mode',
		message: 'Presenter mode:',
		choices: [
			{ title: 'actions: direct reads, wrapped writes', value: 'actions' },
			{ title: 'default: resources and actions', value: 'default' },
			{ title: 'direct: no wrappers', value: 'direct' }
		]
	});
	return mode === undefined ? undefined : presenterMode(mode);
};
export const renderMethods = async (
	methods: RepositoryMethod[],
	verbs: Map<string, string>,
	domain: string,
	mode: PresenterMode,
	validators?: boolean
) => {
	const helpers = new Set<string>();
	const types = new Map<string, string>();
	const blocks: string[] = [];
	for (const method of methods) {
		const verb = verbs.get(method.name);
		if (!verb && mode !== 'direct')
			throw new Error('Cannot determine HTTP method for ' + method.name + '. Use --mode direct or edit manually.');
		const read = verb && ['get', 'head', 'options'].includes(verb);
		const helper = mode === 'direct' ? '' : read ? (mode === 'default' ? 'createAsyncResource' : '') : 'createAsyncAction';
		if (helper) helpers.add(helper);
		const signature = method.params.map((p) => p.name + ': ' + p.type).join(', ');
		const args = method.params.map((p) => p.name.replace(/\?$/, ''));
		const index = args.findIndex((name) => ['command', 'request', 'body', 'data'].includes(name));
		const param = method.params[index];
		if (!read && param && !['FormData', 'Blob', 'File', 'ArrayBuffer', 'string', 'number', 'boolean', 'bigint'].includes(param.type)) {
			const use =
				validators ??
				(await prompts({ type: 'confirm', name: 'validate', message: 'Create validator for ' + method.name + '?', initial: false }))
					.validate;
			if (use === undefined) return;
			if (use) {
				const name =
					(/^[A-Za-z_$][\w$]*$/.test(param.type)
						? param.type.replace(/^I(?=[A-Z])/, '')
						: method.name[0]!.toUpperCase() + method.name.slice(1)) + 'Validator';
				if (types.has(name) && types.get(name) !== param.type) throw new Error('Conflicting validators: ' + name);
				types.set(name, param.type);
				const arg = args[index]!;
				args[index] = (param.name.endsWith('?') ? arg + ' === undefined ? undefined : ' : '') + name + '.validateAndThrow(' + arg + ')';
			}
		}
		const call = 'this.useCases.' + method.name + '(' + args.join(', ') + ')';
		blocks.push('\t' + method.name + '(' + signature + ') {\n\t\treturn ' + (helper ? helper + '(() => ' + call + ')' : call) + ';\n\t}');
	}
	const imports: ImportRequest[] = [
		{ from: '@azure-net/kit/presentation', names: [...helpers] },
		{ from: './Validators', names: [...types.keys()] },
		{ from: domain, names: normalizeTypeImports(methods.flatMap((m) => m.params.map((p) => p.type))), typeOnly: true }
	];
	return { types, imports, body: blocks.join('\n\n') };
};
