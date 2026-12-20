import { importOrder, scriptRegions } from '../../utils/importOrder.js';
import type { Issue } from '../architecture.js';
import type { Rule } from '../core/ProjectAnalysis.js';
export const imports: Rule = (project) => {
	const issues: Issue[] = [];
	for (const [file, entries] of project.imports) {
		if (!entries.length) continue;
		const source = project.sources.get(file)!;
		const regions = scriptRegions(project.svelte.get(file) ?? source.text, file);
		let previous = 0,
			region = -1;
		for (const entry of entries) {
			if (/\.(?:ts|js)(?:$|[?#])/.test(entry.source) && project.resolve(file, entry.source))
				issues.push({ file, line: entry.line, message: 'Import "' + entry.source + '" must not include .ts/.js extension' });
			if (entry.kind === 'export' || entry.kind === 'dynamic') continue;
			if (file.endsWith('.svelte')) {
				const current = regions.findIndex((r) => source.getLineAndCharacterOfPosition(r.end).line + 1 >= entry.line);
				if (current !== region) {
					previous = 0;
					region = current;
				}
			}
			const order = importOrder(entry.source, entry.kind);
			if (order < previous)
				issues.push({
					file,
					line: entry.line,
					message: 'Import order violation: value imports first, then type imports, then side-effect imports'
				});
			previous = Math.max(previous, order);
		}
	}
	return issues;
};
