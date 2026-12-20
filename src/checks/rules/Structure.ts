import path from 'node:path';
import { appRoot, location, type Issue } from '../architecture.js';
import type { Rule } from '../core/ProjectAnalysis.js';

export const structure: Rule = (project) => {
	const issues: Issue[] = [];
	const issue = (file: string, message: string) => issues.push({ file, line: 1, message });
	for (const dir of project.dirs) {
		const relative = path.relative(project.root, dir).split(path.sep);
		if (relative[0] === 'routes') continue;
		const name = path.basename(dir);
		if (['consts', 'utils', 'common'].includes(name.toLowerCase()))
			issue(dir, 'Utility directories Consts/utils/common are prohibited throughout src except src/routes');
		if (name.toLowerCase() === 'shared' && dir !== path.join(appRoot(), 'Presentation', 'Shared'))
			issue(dir, 'Shared is allowed only at src/app/Presentation/Shared or in routes');
		if (relative[0] === 'platform' && relative.length === 1) issue(dir, 'Legacy platform must migrate to ApplicationCore and bootstrap');
		if (relative[0] !== 'app' || relative.length === 1) continue;
		if (!/^[A-Z][A-Za-z0-9]*$/.test(name)) issue(dir, 'App directories must use PascalCase alphanumeric names');
		const p = relative.slice(1);
		const allowed = (names: string[]) => {
			if (!names.includes(name)) issue(dir, 'Allowed folders: ' + names.join(', '));
		};
		if (p.length === 1) allowed(['ApplicationCore', 'Contexts', 'Presentation']);
		if (p[0] === 'Contexts') {
			if (p[1] === 'SharedKernel') {
				if (p.length === 3) allowed(['Contracts', 'Domain']);
			} else if (p.length === 4) allowed(['Domain', 'Application', 'Infrastructure']);
		}
		if (p[0] === 'Presentation') {
			if (p.length === 2 && ['ui', 'scopes', 'shell', 'routes'].includes(name.toLowerCase()))
				issue(dir, 'Presentation requires an AppBoundary (including Shared)');
			if (p.length === 3) allowed(['Scopes', 'Shell', 'Ui']);
			if (p.length === 4 && p[2] === 'Ui') allowed(['Actions', 'Components', 'Style']);
			if (p.length === 5 && p[3] === 'Components') allowed(['Scopes', 'Composite', 'Page', 'Core']);
		}
	}
	for (const file of project.files) {
		const name = path.basename(file);
		if (
			location(file)[0] !== '..' &&
			name !== 'index.ts' &&
			!/^[A-Z][A-Za-z0-9]*(?:\.(?:test|spec|stories))?(?:\.(?:module|svelte|d))?\.[A-Za-z0-9]+$/.test(name)
		)
			issue(file, 'App files must use PascalCase (except index.ts; module, svelte and declaration suffixes are allowed)');
	}
	return issues;
};
