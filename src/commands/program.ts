import { registerOpenApi } from './openapi.js';
import { Command } from 'commander';
import { registerProject } from './project.js';
import { registerScaffolds } from './scaffolds.js';
import { registerGenerate } from './generate.js';
import { registerChecks } from './checks.js';
import { registerAi } from './ai.js';

export const createProgram = (version: string) => {
	const program = new Command().name('azure-net').description('Azure-Net architecture tooling').version(version);
	registerProject(program);
	registerScaffolds(program);
	registerGenerate(program);
	registerChecks(program);
	registerAi(program);
	registerOpenApi(program);
	return program;
};
