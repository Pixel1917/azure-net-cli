import path from 'node:path';
import prompts from 'prompts';
import { applyChanges } from '../../utils/fileChanges.js';
import { planRoutes } from '../routes/generateRoutes.js';
import { askName, componentWorkspace, planComponent } from './generateComponent.js';

export const routeSegments = (route: string) => {
	if (route === '/') return [];
	const segments = route.replace(/^\//, '').split('/');
	if (
		segments.some((s) => !s || s.startsWith('.') || s.startsWith('+') || s === 'node_modules' || /[\\?#:\p{Cc}]/u.test(s) || s.trim() !== s)
	)
		throw new Error('Expected a SvelteKit route directory, e.g. /(public)/catalog/[id].');
	const pattern = route.replace(/\[(?:x\+[\da-f]{2}|u\+[\da-f]{4,6})\]/g, '_');
	const remaining = pattern.replace(/\[\[[\w-]+(?:=[\w-]+)?\]\]|\[(?:\.\.\.)?[\w-]+(?:=[\w-]+)?\]/g, '');
	if (remaining.includes('[') || remaining.includes(']') || /\]\[|\[\.\.\.[^\]]+\]\/\[\[/.test(pattern))
		throw new Error('Invalid SvelteKit route parameters: ' + route);
	return segments;
};
export default async function generatePage(options: { boundary?: string; name?: string; route?: string }) {
	const workspace = await componentWorkspace(options.boundary);
	if (!workspace) return;
	const name = options.name ?? (await askName());
	if (!name) return;
	const route =
		options.route ?? (await prompts({ type: 'text', name: 'route', message: 'SvelteKit route (e.g. /(public)/catalog/[id]):' })).route;
	if (!route) return;
	const segments = routeSegments(route);
	const component = await planComponent(path.join(workspace.path, 'Ui', 'Components', 'Page'), name);
	const from = workspace.alias + '/Ui/Components/Page/' + component.parts.join('/');
	const file = path.resolve('src/routes', ...segments, '+page.svelte');
	const updated = `<script lang="ts">\n\timport { ${component.name} } from '${from}';\n</script>\n\n<${component.name} />\n`;
	const routes = await planRoutes(segments);
	await applyChanges([...component.changes, { file, original: null, updated }, ...routes]);
	console.log('Page generated: ' + path.relative(process.cwd(), file));
}
