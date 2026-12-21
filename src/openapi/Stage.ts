import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { generateFeature } from '../generate/feature/generateFeature.js';
import { ensureDomainScaffold, getDomainTypes } from '../generate/domain/DomainStructure.js';
import { getAggregatePath } from '../utils/architecture.js';
import { current, parseSource, type FileChange } from '../utils/fileChanges.js';
import { resolveConfig } from '../config/resolveConfig.js';
import type { Selection, Plan } from './Mapping.js';

import { safePath, sources } from '../utils/projectSources.js';
export { safePath };
const pretty = (file: string, text: string) => ts.createPrinter().printFile(parseSource(file, text));
function merge(file: string, old: string, local: string, next: string) {
	if (local === old || pretty(file, local) === pretty(file, old)) return next;
	if (old === next || local === next) return local;
	const parse = (input: string) => {
		const ast = parseSource(file, input);
		const item = ast.statements.find(ts.isInterfaceDeclaration);
		if (!item || ast.statements.some((s) => s !== item && !ts.isImportDeclaration(s))) return;
		const fields = new Map<string, ts.TypeElement>();
		for (const member of item.members) {
			if (!ts.isPropertySignature(member) || fields.has(member.name.getText(ast))) return;
			fields.set(member.name.getText(ast), member);
		}
		return { ast, item, fields };
	};
	const base = parse(old),
		user = parse(local),
		updated = parse(next);
	const conflict = () => {
		throw Error('Manual edit conflicts with OpenAPI: ' + file);
	};
	if (!base || !user || !updated) return conflict();
	if (old.slice(0, base.item.members.pos) !== next.slice(0, updated.item.members.pos) || user.item.name.text !== base.item.name.text)
		return conflict();
	const edits: { start: number; end: number; text: string }[] = [];
	for (const [name, field] of updated.fields) {
		const before = base.fields.get(name)?.getText(base.ast);
		const after = field.getText(updated.ast);
		const existing = user.fields.get(name);
		if (before === after || existing?.getText(user.ast) === after) continue;
		if (before === undefined && !existing) edits.push({ start: user.item.members.end, end: user.item.members.end, text: '\n ' + after });
		else if (existing && existing.getText(user.ast) === before)
			edits.push({ start: existing.getStart(user.ast), end: existing.end, text: after });
		else return conflict();
	}
	for (const name of base.fields.keys()) if (!updated.fields.has(name)) return conflict();
	for (const edit of edits.sort((a, b) => b.start - a.start)) local = local.slice(0, edit.start) + edit.text + local.slice(edit.end);
	return local;
}
const shared = (file: string) => file.endsWith('/index.ts') || file.endsWith('/Composition.ts');
async function checkExistingTypes(selection: Selection, plan: Plan, domain: string) {
	const types = await getDomainTypes(selection.context, selection.aggregate);
	const printer = ts.createPrinter({ removeComments: true });
	for (const type of plan.types) {
		const existing = types.find((t) => t.name === type.name);
		if (!existing) continue;
		const file = path.join(domain, existing.layer, existing.fileName + '.ts');
		const source = parseSource(file, await fs.readFile(file, 'utf8'));
		const item = source.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === type.name);
		const fields = Object.entries(type.fields);
		const matches =
			item &&
			!item.heritageClauses &&
			!item.typeParameters &&
			item.members.length === fields.length &&
			item.members.every((member) => {
				if (!ts.isPropertySignature(member) || !member.type || !ts.isIdentifier(member.name)) return false;
				const key = member.name.text + (member.questionToken ? '?' : '');
				return Object.hasOwn(type.fields, key) && printer.printNode(ts.EmitHint.Unspecified, member.type, source) === type.fields[key];
			});
		if (!matches) throw Error('Conflicting existing OpenAPI type: ' + type.name + ' in ' + file);
	}
}
export async function stage(selection: Selection, plan: Plan, previous?: Record<string, string>) {
	const root = process.cwd();
	const cfg = await resolveConfig();
	const files = await sources('src/app');
	const context = 'src/app/Contexts/' + selection.context;
	const aggregate = context + '/' + selection.aggregate;
	const scope = 'src/app/Presentation/' + selection.boundary + '/Scopes/' + selection.scope;
	const target = (file: string) =>
		file.startsWith(aggregate + '/') || file === context + '/Composition.ts' || (selection.presenter && file.startsWith(scope + '/'));
	const temp = await fs.mkdtemp(path.join(tmpdir(), 'azure-openapi-'));
	const log = console.log;
	try {
		for (const [file, text] of files) {
			if (!target(file) && !file.startsWith('src/app/ApplicationCore/')) continue;
			if (previous && (Object.hasOwn(previous, file) || file === context + '/Composition.ts' || file === scope + '/index.ts')) continue;
			const dest = path.join(temp, file);
			await fs.mkdir(path.dirname(dest), { recursive: true });
			await fs.writeFile(dest, text);
		}
		await fs.writeFile(path.join(temp, 'azure-net.config.js'), 'export default ' + JSON.stringify(cfg));
		process.chdir(temp);
		console.log = () => {};
		const domain = getAggregatePath(selection.context, selection.aggregate) + '/Domain';
		await checkExistingTypes(selection, plan, domain);
		const names = Object.keys(plan.enums);
		if (names.length) {
			await fs.mkdir(domain + '/Enums', { recursive: true });
			for (const name of names) {
				const file = domain + '/Enums/' + name + '.ts';
				const old = await current(file);
				if (old !== null && pretty(file, old) !== pretty(file, plan.enums[name]!)) throw Error('Conflicting existing enum: ' + name);
				if (old === null) await fs.writeFile(file, plan.enums[name]!);
			}
			await ensureDomainScaffold(
				selection.context,
				selection.aggregate,
				names.map((name) => 'Enums/' + name)
			);
		}
		await generateFeature({ ...selection, types: plan.types, methods: plan.methods }, plan.constraints);
		const generated = await sources('src/app');
		process.chdir(root);
		const changes: FileChange[] = [];
		const outputs: Record<string, string> = {};
		for (const [file, text] of generated) {
			if (!target(file)) continue;
			const original = files.get(file) ?? null;
			const managed = previous && Object.hasOwn(previous, file);
			if (!managed && original === text) continue;
			if (previous && (file === context + '/Composition.ts' || file === scope + '/index.ts')) continue;
			if (!shared(file)) outputs[file] = text;
			if (managed && original === null) throw Error('Missing generated file: ' + file);
			const updated = managed ? merge(file, previous![file]!, original!, text) : text;
			parseSource(file, updated);
			if (updated !== original) changes.push({ file: await safePath(file), original, updated });
		}
		for (const file of Object.keys(previous ?? {}))
			if (!Object.hasOwn(outputs, file)) throw Error('Manual migration required for removed file: ' + file);
		return { changes, outputs };
	} finally {
		console.log = log;
		process.chdir(root);
		await fs.rm(temp, { recursive: true, force: true });
	}
}
