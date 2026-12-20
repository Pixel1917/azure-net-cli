import ts from 'typescript';
import prompts from 'prompts';
import { parseSource } from '../../utils/fileChanges.js';
import type { RepositoryMethod } from './PresenterSource.js';

export const existingPresenter = (content: string, name: string, useCases: string) => {
	const source = parseSource(name + '.ts', content);
	const cls = source.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === name);
	if (
		!cls ||
		!cls.members.some(
			(m) =>
				ts.isConstructorDeclaration(m) &&
				m.parameters.some(
					(p) =>
						p.name.getText(source) === 'useCases' && p.type?.getText(source) === 'I' + useCases && ts.isParameterPropertyDeclaration(p, m)
				)
		)
	)
		throw new Error('Expected ' + name + ' with a useCases: I' + useCases + ' constructor property.');
	const names = new Set(cls.members.map((m) => m.name?.getText(source).replace(/^['"]|['"]$/g, '')));
	return { names, append: (body: string) => content.slice(0, cls.end - 1).trimEnd() + '\n\n' + body + '\n' + content.slice(cls.end - 1) };
};

export const selectMissing = async (methods: RepositoryMethod[], existing: Set<string | undefined>, method?: string, all?: boolean) => {
	const missing = methods.filter((m) => !existing.has(m.name));
	if (method && all) throw new Error('Choose a method or --all.');
	if (method) {
		if (!methods.some((m) => m.name === method)) throw new Error('Unknown method: ' + method);
		return missing.filter((m) => m.name === method);
	}
	if (all || !missing.length) return missing;
	const { names } = await prompts({
		type: 'multiselect',
		name: 'names',
		message: 'Add missing methods:',
		choices: missing.map((m) => ({ title: m.name, value: m.name }))
	});
	return missing.filter((m) => names?.includes(m.name));
};
