import ts from 'typescript';
import { readFile, writeFile } from 'node:fs/promises';
import { loadUserConfig, resolveConfigFile } from './loadConfig.js';
import { resolveConfig } from './resolveConfig.js';

const template = (field: string) =>
	"import { defineConfig } from '@azure-net/cli';\n\nexport default defineConfig({\n\t" + field + '\n});\n';

export const initializeConfig = async (cwd = process.cwd(), boundaries?: string[], manager?: import('./types.js').PackageManager) => {
	const { exists, filepath } = resolveConfigFile(cwd);
	const config = await resolveConfig(cwd);
	if (exists || !config.appBoundaries.length) return;
	const names = (boundaries ?? config.appBoundaries).filter((name) => name !== 'Shared').map((name) => "'" + name + "'");
	await writeFile(
		filepath,
		template('appBoundaries: [' + names.join(', ') + ']' + (manager ? ',\n\tpackageManager: ' + JSON.stringify(manager) : '')),
		{ flag: 'wx' }
	);
};

export const prepareConfigUpdate = async (...args: ['defaultValidator', string] | ['runChecksBeforePush', boolean]) => {
	const { exists, filepath } = resolveConfigFile();
	const original = exists ? await readFile(filepath, 'utf8') : '';
	if (exists) await loadUserConfig();
	const content = updateConfig(original, args[0], args[1]);
	return async () => {
		if (content === original) return;
		if (exists && (await readFile(filepath, 'utf8')) !== original) throw new Error('Config changed during update: ' + filepath);
		await writeFile(filepath, content, { flag: exists ? 'w' : 'wx' });
	};
};

export function updateConfig(content: string, key: string, name: string | boolean): string {
	if (!content.trim()) return template(key + ': ' + JSON.stringify(name));
	const source = ts.createSourceFile('azure-net.config.ts', content, ts.ScriptTarget.Latest, true);
	const exported = source.statements.find(ts.isExportAssignment);
	if (!exported || exported.isExportEquals) throw new Error('Cannot update configuration: expected a default-exported config.');
	let expression = exported.expression;
	if (ts.isCallExpression(expression) && expression.expression.getText(source) === 'defineConfig' && expression.arguments.length === 1)
		expression = expression.arguments[0]!;
	while (ts.isParenthesizedExpression(expression) || ts.isSatisfiesExpression(expression) || ts.isAsExpression(expression))
		expression = expression.expression;
	const override = () => {
		const replacement = '{ ...(' + expression.getText(source) + '), ' + key + ': ' + JSON.stringify(name) + ' }';
		return content.slice(0, expression.getStart(source)) + replacement + content.slice(expression.end);
	};
	if (ts.isObjectLiteralExpression(expression)) {
		const properties = [...expression.properties].reverse();
		const index = properties.findIndex(
			(item) => item.name && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text === key
		);
		const property = properties[index];
		if (property && (properties.slice(0, index).some(ts.isSpreadAssignment) || !ts.isPropertyAssignment(property))) return override();
		if (property && ts.isPropertyAssignment(property)) {
			if (ts.isStringLiteral(property.initializer) && property.initializer.text === name) return content;
			if (property.initializer.getText(source) === JSON.stringify(name)) return content;
			return content.slice(0, property.initializer.getStart(source)) + JSON.stringify(name) + content.slice(property.initializer.end);
		}
		const last = expression.properties.at(-1);
		const newline = content.includes('\r\n') ? '\r\n' : '\n';
		const indent = last ? (content.slice(0, last.getStart(source)).match(/(?:^|\n)([ \t]+)$/)?.[1] ?? '\t') : '\t';
		const prefix = content.slice(0, expression.end - 1).trimEnd();
		let result = prefix + newline + indent + key + ': ' + JSON.stringify(name) + newline + content.slice(expression.end - 1);
		if (last && !expression.properties.hasTrailingComma) result = result.slice(0, last.end) + ',' + result.slice(last.end);
		return result;
	}
	return override();
}
