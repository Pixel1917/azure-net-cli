import path from 'node:path';
import prompts from 'prompts';
import { writeIfNotExists } from '../utils/fileUtils.js';
import { toPascalCase, toCamelCase } from '../utils/contextUtils.js';
import { assertArtifactName, exportArtifacts, validationPath } from '../utils/coreArtifacts.js';

const createValidatorRuleTemplate = (ruleName: string): string => `import type { ValidationRule } from '@azure-net/kit/validation';

export const ${ruleName} = <TValue = unknown, TData = unknown>(): ValidationRule<TValue, TData> => {
  return ({ value }) => {
    void value;
    return true;
  };
};
`;

export default async function createValidatorRule(): Promise<void> {
	const { ruleNameRaw } = await prompts({
		type: 'text',
		name: 'ruleNameRaw',
		message: 'Validator rule name:',
		initial: 'File'
	});

	if (ruleNameRaw === undefined) return;
	const pascalName = toPascalCase(ruleNameRaw);
	const camelName = toCamelCase(pascalName);
	assertArtifactName(camelName);
	const root = validationPath();
	const rulesPath = path.join(root, 'CustomRules');
	await writeIfNotExists(path.join(rulesPath, pascalName + '.ts'), createValidatorRuleTemplate(camelName));
	await exportArtifacts(rulesPath, pascalName);
	await exportArtifacts(root, 'CustomRules');
}
