import type { Plan } from './Mapping.js';
export interface Difference {
	path: string;
	before?: unknown;
	after?: unknown;
	breaking: boolean;
}
export function compare(before: Plan, after: Plan) {
	const changes: Difference[] = [];
	const add = (path: string, a: unknown, b: unknown, breaking = true) => {
		if (JSON.stringify(a) !== JSON.stringify(b)) changes.push({ path, before: a, after: b, breaking });
	};
	const fields = (p: Plan) =>
		new Map(
			p.types.flatMap((type) =>
				Object.entries(type.fields).map(
					([field, value]) => [type.name + '.' + field.replace(/\?$/, ''), { type: value, optional: field.endsWith('?') }] as const
				)
			)
		);
	const left = fields(before),
		right = fields(after);
	for (const key of new Set([...left.keys(), ...right.keys()])) {
		const a = left.get(key),
			b = right.get(key);
		add(key, a, b, !!a || !b?.optional);
	}
	for (const key of ['enums', 'constraints'] as const) {
		for (const name of new Set([...Object.keys(before[key]), ...Object.keys(after[key])]))
			add(key + '.' + name, before[key][name], after[key][name]);
	}
	for (const method of before.methods)
		add(
			'methods.' + method.name,
			method,
			after.methods.find((m) => m.name === method.name)
		);
	for (const method of after.methods)
		if (!before.methods.some((m) => m.name === method.name)) add('methods.' + method.name, undefined, method, false);
	return changes;
}
