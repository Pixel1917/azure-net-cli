#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createProgram } from './commands/program.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
createProgram(version)
	.parseAsync()
	.catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	});
