import { Command } from 'commander';
import { registerProject } from './project.js';
import { registerScaffolds } from './scaffolds.js';
import { registerGenerate } from './generate.js';
import { registerChecks } from './checks.js';

export const createProgram = (version: string) => {
	const program = new Command().name('azure-net').description('Azure-Net architecture tooling').version(version);
	registerProject(program);
	registerScaffolds(program);
	registerGenerate(program);
	registerChecks(program);
	return program;
};
