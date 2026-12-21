import { createHash } from 'node:crypto';
import prompts from 'prompts';
import fs from 'node:fs/promises';
import { normalizePascalName } from '../utils/architecture.js';
import { current, applyChanges } from '../utils/fileChanges.js';
import { discoverHttpSources } from '../utils/httpSources.js';
import { configFile, template, resolveSource, readDocument, listSources, type Document } from './Document.js';
import { mapFeature, type Plan, type Selection } from './Mapping.js';
import { stage, safePath } from './Stage.js';
import { compare } from './Diff.js';
import type { OpenApiSource } from './index.js';

type Options = Partial<Selection> & {
	source?: string;
	tag?: string;
	operation?: string[];
	json?: boolean;
	dryRun?: boolean;
	yes?: boolean;
	breakingOnly?: boolean;
	sources?: boolean;
	schema?: string;
};
type Binding = { sourceId: string; selection: Selection; plan: Plan; outputs: Record<string, string> };
const dir = '.azure-net/openapi';
const output = (json: boolean | undefined, result: object) => console.log(JSON.stringify(result, null, json ? undefined : 2));
const ask = async (question: prompts.PromptObject) => {
	const answer = await prompts({ ...question, name: 'value' });
	if (answer.value === undefined) throw Error('Cancelled.');
	return answer.value;
};
const interactive = (o: Options) => process.stdin.isTTY && !o.json && !o.yes;
const validate = (s: Selection) => {
	for (const name of [s.name, s.context, s.aggregate, s.datasource, ...(s.presenter ? [s.boundary, s.scope] : [])]) {
		if (typeof name !== 'string' || !/^[A-Z][A-Za-z0-9]*$/.test(name))
			throw Error('Expected PascalCase context, aggregate, datasource and presenter settings.');
	}
	if (s.presenter && !s.composition) throw Error('Presenter requires composition.');
	if (s.validators && !s.presenter) throw Error('Validators require presenter.');
	if (!s.operations.length) throw Error('Select at least one operation.');
};
const select = async (doc: Document, source: OpenApiSource, o: Options): Promise<Selection> => {
	const wizard = interactive(o);
	const field = async (value: string | undefined, label: string, initial?: string) => {
		if (value) return normalizePascalName(value);
		if (!wizard) throw Error('Specify --' + label.toLowerCase());
		return normalizePascalName(await ask({ type: 'text', name: 'value', message: label, initial }));
	};
	if (o.operation && o.tag) throw Error('Choose either --operation or --tag, not both.');
	let ids = o.operation?.map((id) => doc.find(id).id);
	if (!ids) {
		let tag = o.tag;
		if (!tag && wizard) {
			const tags = [...new Set(doc.operations.map((op) => op.tag))];
			tag = await ask({ name: 'value', type: 'select', message: 'API group', choices: tags.map((value) => ({ title: value, value })) });
		}
		if (!tag) throw Error('Provide --tag or repeat --operation "GET /path".');
		ids = doc.operations.filter((op) => op.tag === tag).map((op) => op.id);
		if (!ids.length) throw Error('Unknown group: ' + tag);
		if (wizard)
			ids = await ask({
				name: 'value',
				type: 'multiselect',
				message: 'Operations',
				min: 1,
				choices: ids.map((value) => ({ title: value, value }))
			});
	}
	const context = await field(o.context, 'Context');
	const aggregate = await field(o.aggregate, 'Aggregate');
	const name = o.name ? normalizePascalName(o.name) : aggregate;
	let datasource = o.datasource ?? source.datasource;
	if (!datasource) {
		const sources = await discoverHttpSources(true);
		if (sources.length === 1) datasource = sources[0];
		else if (wizard && sources.length)
			datasource = await ask({
				name: 'value',
				type: 'select',
				message: 'Datasource',
				choices: sources.map((value) => ({ title: value, value }))
			});
	}
	if (!datasource) throw Error('Specify --datasource or configure a source.');
	const composition = o.composition !== false;
	const presenter =
		o.presenter ??
		(o.boundary || o.scope || o.validators
			? true
			: wizard && composition
				? await ask({ name: 'value', type: 'confirm', message: 'Generate presenter?', initial: true })
				: false);
	const boundary = presenter ? await field(o.boundary, 'Boundary', 'Public') : undefined;
	const scope = presenter ? await field(o.scope, 'Scope', aggregate) : undefined;
	const validators =
		o.validators ??
		(wizard && presenter ? await ask({ name: 'value', type: 'confirm', message: 'Generate validators?', initial: true }) : false);
	return {
		context,
		aggregate,
		name,
		datasource,
		operations: ids!,
		composition,
		presenter,
		scope,
		boundary,
		validators,
		tag: !wizard && !o.operation ? o.tag : undefined
	};
};
const bindingFile = (s: Selection) => dir + '/' + [s.context, s.aggregate, s.name].join('.') + '.json';
async function bindings(o: Options, sourceId: string) {
	await safePath(dir);
	const names = (
		await fs.readdir(dir).catch((e: NodeJS.ErrnoException) => {
			if (e.code !== 'ENOENT') throw e;
			return [];
		})
	).filter((n) => n.endsWith('.json'));
	const results = [];
	for (const name of names) {
		const file = await safePath(dir + '/' + name);
		const text = await fs.readFile(file, 'utf8');
		const data = JSON.parse(text) as Binding;
		if (data.sourceId !== sourceId) continue;
		const s = data.selection;
		validate(s);
		if (bindingFile(s) !== file) throw Error('Invalid binding: ' + file);
		if ((o.context && s.context !== o.context) || (o.aggregate && s.aggregate !== o.aggregate) || (o.name && s.name !== o.name)) continue;
		results.push({ data, text, file });
	}
	if (!results.length) throw Error('No matching OpenAPI bindings. Run openapi generate first.');
	return results;
}
export async function execute(action: string, o: Options) {
	if (action === 'init') {
		if (!o.dryRun) await fs.writeFile(configFile, template, { flag: 'wx' });
		return output(o.json, { file: configFile, dryRun: !!o.dryRun });
	}
	if (!o.source && interactive(o) && !(await current(configFile)))
		o.source = await ask({ name: 'value', type: 'text', message: 'OpenAPI file or URL' });
	if (o.sources) return output(o.json, { sources: await listSources() });
	const source = await resolveSource(o.source);
	const sourceId = createHash('sha256')
		.update(source.key ?? source.source)
		.digest('hex');
	const doc = await readDocument(source);
	if (action === 'inspect') {
		if (o.schema) {
			const schemas = doc.raw.components?.schemas ?? {};
			if (!Object.hasOwn(schemas, o.schema)) throw Error('Unknown schema: ' + o.schema);
			return output(o.json, { name: o.schema, schema: schemas[o.schema] });
		}
		const operations = doc.operations
			.filter((op) => !o.tag || op.tag === o.tag)
			.map((op) => {
				const { schema, media, code } = doc.response(op);
				return {
					id: op.id,
					tag: op.tag,
					operationId: op.endpoint.operationId,
					status: code,
					media,
					schema: schema?.$ref ?? schema?.type ?? (schema ? 'inline' : 'missing')
				};
			});
		return output(o.json, { version: doc.raw.openapi, operations });
	}
	let selection: Selection;
	let snapshot: { data: Binding; text: string; file: string } | undefined;
	let plan: Plan;
	if (action === 'generate') {
		selection = await select(doc, source, o);
		validate(selection);
		if ((await current(await safePath(bindingFile(selection)))) !== null) throw Error('Already generated. Use openapi diff or sync.');
		plan = mapFeature(doc, source, selection);
	} else {
		const saved = await bindings(o, sourceId);
		if (action === 'sync' && saved.length !== 1) throw Error('Select one binding with --context --aggregate --name.');
		const reports = saved.map((entry) => {
			const s = entry.data.selection;
			const missing = s.operations.filter((id) => !doc.operations.some((op) => op.id === id));
			const extra = s.tag ? doc.operations.filter((op) => op.tag === s.tag && !s.operations.includes(op.id)).map((op) => op.id) : [];
			const selected = { ...s, operations: [...s.operations, ...extra] };
			const next = missing.length ? undefined : mapFeature(doc, source, selected);
			const changes = next
				? compare(entry.data.plan, next)
				: missing.map((path) => ({ path, breaking: true, before: 'operation removed' }));
			return { entry, next, changes, selected };
		});
		if (action !== 'sync') {
			const changes = reports.flatMap((r) => r.changes.map((change) => ({ binding: r.entry.file, ...change })));
			if (action === 'check' && changes.some((c) => !o.breakingOnly || c.breaking)) process.exitCode = 1;
			return output(o.json, { changes });
		}
		const report = reports[0]!;
		if (!report.next) throw Error('Operation removed. Manual migration required.');
		if (!report.changes.length) return output(o.json, { changes: [] });
		snapshot = report.entry;
		selection = report.selected;
		plan = report.next;
	}
	const { changes, outputs } = await stage(selection, plan, snapshot?.data.outputs);
	const file = bindingFile(selection);
	const report = { selection, methods: plan.methods, warnings: plan.warnings, files: changes.map((c) => c.file), binding: file };
	changes.push({ file, original: snapshot?.text ?? null, updated: JSON.stringify({ sourceId, selection, plan, outputs }, null, 2) + '\n' });
	if (!o.json) output(false, report);
	if (!o.dryRun) {
		if (!o.yes) {
			if (!interactive(o)) throw Error('Review --dry-run and pass --yes to write files.');
			if (!(await ask({ name: 'value', type: 'confirm', message: 'Apply all listed changes?', initial: false }))) return;
		}
		await applyChanges(changes);
	}
	if (o.json) output(true, { ...report, written: !o.dryRun });
}
