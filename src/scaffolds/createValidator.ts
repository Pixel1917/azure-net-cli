import { prepareConfigUpdate } from '../config/updateConfig.js';
import path from 'node:path';
import prompts from 'prompts';
import ts from 'typescript';
import { writeIfNotExists } from '../utils/fileUtils.js';
import { toPascalCase } from '../utils/contextUtils.js';
import { assertArtifactName, existsFile, exportArtifacts, namedExport, readSource, validationPath } from '../utils/coreArtifacts.js';

const catalogs = {
	ru: 'validationMessagesRu',
	en: 'validationMessagesEn',
	i18n: 'validationMessagesI18n'
} as const;

const validatorTemplate = (
	factoryName: string,
	messagesImportName: string
): string => `import { Validator, ${messagesImportName} as validationMessages } from '@azure-net/kit/validation';
import type { ValidatorOptions } from '@azure-net/kit/validation';

const validatorConfiguration: ValidatorOptions = {
  ${messagesImportName === 'validationMessagesI18n' ? 'locales' : 'messages'}: validationMessages,
  unknownKeys: 'reject'
};

export abstract class ${factoryName}<T extends object, TContext = unknown> extends Validator<T, TContext> {
  static override readonly configuration = validatorConfiguration;
}
`;

export default async function createValidator(options?: { name: string; messages?: keyof typeof catalogs }): Promise<void> {
	const { validatorNameRaw } = options
		? { validatorNameRaw: options.name }
		: await prompts({
				type: 'text',
				name: 'validatorNameRaw',
				message: 'Base validator name:',
				initial: 'BaseValidator'
			});

	if (validatorNameRaw === undefined) return;
	const validatorName = toPascalCase(validatorNameRaw);
	assertArtifactName(validatorName, ['Validator', 'ValidatorOptions', 'CustomRules']);
	const root = validationPath();
	const filePath = path.join(root, validatorName + '.ts');
	let content: string | undefined;
	if (await existsFile(filePath)) {
		const source = await readSource(filePath);
		if (
			!source.statements.some(
				(s) =>
					ts.isClassDeclaration(s) &&
					namedExport(s) === validatorName &&
					s.modifiers?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword) &&
					s.typeParameters?.length
			)
		)
			throw new Error('Expected an exported generic abstract class ' + validatorName + ' in ' + filePath);
	} else {
		const { preset } = options
			? { preset: options.messages ?? 'i18n' }
			: await prompts({
					type: 'select',
					name: 'preset',
					message: 'Choose validation messages:',
					choices: [
						{ title: 'Russian', value: 'ru' },
						{ title: 'English', value: 'en' },
						{ title: 'i18n', value: 'i18n' }
					],
					initial: 2
				});

		if (preset === undefined) return;
		content = validatorTemplate(validatorName, catalogs[preset as keyof typeof catalogs]);
	}
	const { useAsDefault } = options
		? { useAsDefault: true }
		: await prompts({
				type: 'confirm',
				name: 'useAsDefault',
				message: 'Use this base validator as default for the project?',
				initial: true
			});

	if (useAsDefault === undefined) return;
	const saveConfig = useAsDefault ? await prepareConfigUpdate('defaultValidator', validatorName) : undefined;
	if (content) await writeIfNotExists(filePath, content);
	await exportArtifacts(root, validatorName);
	if (saveConfig) {
		await saveConfig();
		console.log('Default base validator saved.');
	}
}
