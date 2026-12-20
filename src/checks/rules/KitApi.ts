import ts from 'typescript';
import { issueAt, type Rule } from '../core/ProjectAnalysis.js';
import type { Issue } from '../architecture.js';

const replacements = new Map(
	Object.entries({
		createApp: 'new AzureNetKitApp()',
		CreateServiceContainer: 'CompositionRoot',
		CreateDiContainer: 'CompositionRoot',
		RegisterProvider: 'createProvider',
		BaseHttpDatasource: 'IHttpDatasource and a project-specific request method',
		HttpServiceInstance: 'HttpClient',
		EventSourceInstance: 'NativeSseClient or FetchSseClient',
		Schema: 'Validator',
		AzureNetPlugin: 'createServerHooks and createClientHooks',
		createPresenterFactory: 'a presenter class and createProvider'
	})
);
export const kitApi: Rule = (project) => {
	const issues: Issue[] = [];
	for (const source of project.sources.values()) {
		for (const node of source.statements) {
			if (
				!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) ||
				!node.moduleSpecifier ||
				!ts.isStringLiteral(node.moduleSpecifier)
			)
				continue;
			const spec = node.moduleSpecifier.text;
			if (!/^@azure-net\/kit(?:\/|$)/.test(spec)) continue;
			if (spec === '@azure-net/kit/delivery' || spec === '@azure-net/kit/plugin')
				issues.push(
					issueAt(
						node,
						'Removed entry ' +
							spec +
							'. Use ' +
							(spec.endsWith('plugin') ? 'createServerHooks and createClientHooks' : '@azure-net/kit/presentation')
					)
				);
			const clause = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
			if (clause && (ts.isNamedImports(clause) || ts.isNamedExports(clause)))
				for (const item of clause.elements) {
					const name = (item.propertyName ?? item.name).text;
					if (replacements.has(name)) issues.push(issueAt(item, name + ' was removed in Kit 7. Use ' + replacements.get(name)));
				}
		}
	}
	return issues;
};
