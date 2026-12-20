import { normalizePascalName } from '../../utils/architecture.js';
import { assertArtifactName } from '../../utils/coreArtifacts.js';

export const suffixes = { Resources: 'Resource', Commands: 'Command', Queries: 'Query', Enums: 'Enum', Types: '', Ports: '' } as const;
export type Category = keyof typeof suffixes;
export type TypeLayer = Exclude<Category, 'Commands' | 'Queries'> | 'DTO' | 'Entities';
export type DomainType = { name: string; layer: TypeLayer; fileName: string };

export const domainArtifact = (category: Category, input: string) => {
	const raw = input.trim();
	const typed = category === 'Enums' || category === 'Types';
	const base = normalizePascalName(typed ? raw : raw.replace(/^I(?=[A-Z])/, ''));
	const suffix = suffixes[category];
	const stem = base.endsWith(suffix) ? base : base + suffix;
	assertArtifactName(stem);
	const name = typed ? stem : 'I' + stem;
	const dto = category === 'Commands' || category === 'Queries';
	const layer: TypeLayer = dto ? 'DTO' : category;
	const fileName = dto ? category + '/' + stem : stem;
	const content =
		category === 'Enums'
			? `export enum ${name} {}\n`
			: category === 'Types'
				? `export type ${name} = unknown;\n`
				: `export interface ${name} {}\n`;
	return { name, layer, fileName, content };
};
