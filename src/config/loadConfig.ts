import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateConfig } from './validateConfig.js';
import type { AzureNetConfig } from './types.js';

export const resolveConfigFile = (cwd = process.cwd()) => {
	const ts = path.resolve(cwd, 'azure-net.config.ts');
	const js = path.resolve(cwd, 'azure-net.config.js');
	if (existsSync(ts)) return { filepath: ts, exists: true };
	if (existsSync(js)) return { filepath: js, exists: true };
	return { filepath: ts, exists: false };
};

let revision = 0;
let cached: { filepath: string; source: string; result: Promise<AzureNetConfig> } | undefined;

export const evaluateConfig = async (
	filepath: string,
	source: string,
	entry = '@azure-net/cli',
	target = new URL('./index.js', import.meta.url)
) => {
	const url = pathToFileURL(filepath);
	url.searchParams.set('azure-net', String(++revision));
	if (filepath.endsWith('.ts')) {
		const { default: ts } = await import('typescript');
		const result = ts.transpileModule(source, {
			fileName: filepath,
			reportDiagnostics: true,
			compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
		});
		const error = result.diagnostics?.find((item) => item.category === ts.DiagnosticCategory.Error);
		if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
		source = result.outputText;
	}
	const hooks = registerHooks({
		resolve(specifier, context, next) {
			if (context.parentURL === url.href && specifier === entry) return { url: target.href, shortCircuit: true };
			return next(specifier, context);
		},
		load(id, context, next) {
			if (id === url.href) return { format: 'module', source, shortCircuit: true };
			return next(id, context);
		}
	});
	try {
		return (await import(url.href)).default as unknown;
	} finally {
		hooks.deregister();
	}
};

export const loadUserConfig = async (cwd = process.cwd()): Promise<AzureNetConfig> => {
	const { filepath: requested, exists } = resolveConfigFile(cwd);
	if (!exists) return {};
	const filepath = await realpath(requested);
	try {
		const source = await readFile(filepath, 'utf8');
		if (cached?.filepath !== filepath || cached.source !== source)
			cached = { filepath, source, result: evaluateConfig(filepath, source).then(validateConfig) };
		return await cached.result;
	} catch (error) {
		throw new Error(`Unable to load ${filepath}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
	}
};
