import fs from 'node:fs/promises';
import path from 'node:path';
import prompts from 'prompts';
import { toPascalCase } from '../utils/contextUtils.js';
import { writeIfNotExists, appendBarrelExports } from '../utils/fileUtils.js';
import { getBootstrapPath } from '../utils/architecture.js';

const parseLocales = (rawLocales: string): string[] => {
	const parsed = String(rawLocales ?? '')
		.split(',')
		.map((item) => item.trim())
		.filter((locale) => /^[A-Za-z]+(?:-[A-Za-z0-9]+)*$/.test(locale));

	const unique = Array.from(new Set(parsed));
	return unique.length ? unique : ['en', 'ru'];
};

const createTranslationManagerTemplate = (defaultLocale: string): string => `import { messages } from './Locales';
import { TranslationManager as KitTranslationManager } from '@azure-net/kit/i18n';
import type { InferLocales, InferTranslationKeys, InferTranslationParam } from '@azure-net/kit/i18n';

// bootstrap/index.ts: app.useTranslations(TranslationManager)
export const TranslationManager = new KitTranslationManager({
\tmessages,
\tdefaultLocale: '${defaultLocale}',
\tdetectLocale: true,
\tcookieName: 'current-language'
});

export const { t } = TranslationManager;
export type MessageKeys = InferTranslationKeys<typeof TranslationManager>;
export type TranslationParam = InferTranslationParam<typeof TranslationManager>;
export type AvailableLocales = InferLocales<typeof TranslationManager>;
`;

const createLocalesIndexTemplate = (locales: string[]): string => {
	const lines = locales.map((locale) => `\t'${locale}': () => import('./${toPascalCase(locale)}').then((res) => res.default)`);
	return `export const messages = {\n${lines.join(',\n')}\n};\n`;
};

const createLocaleTemplate = (): string => `export default {};\n`;

export default async function createTranslationManager(options?: { locales: string[]; defaultLocale: string }): Promise<void> {
	const { localesRaw } = options
		? { localesRaw: options.locales.join(',') }
		: await prompts({
				type: 'text',
				name: 'localesRaw',
				message: 'Enter locales (comma separated):',
				initial: 'en, ru'
			});

	const locales = parseLocales(String(localesRaw ?? 'en, ru'));

	const { defaultLocale } =
		options ??
		(await prompts({
			type: 'select',
			name: 'defaultLocale',
			message: 'Choose default locale:',
			choices: locales.map((locale) => ({ title: locale, value: locale })),
			initial: 0
		}));

	const selectedDefaultLocale = String(defaultLocale ?? locales[0] ?? 'en');

	if (!locales.includes(selectedDefaultLocale)) throw new Error('Invalid default locale');
	const translationRoot = path.join(getBootstrapPath(), 'Localization');
	const localesRoot = path.join(translationRoot, 'Locales');
	await fs.mkdir(localesRoot, { recursive: true });

	await writeIfNotExists(path.join(translationRoot, 'TranslationManager.ts'), createTranslationManagerTemplate(selectedDefaultLocale));
	await appendBarrelExports(path.join(translationRoot, 'index.ts'), ['./TranslationManager']);
	await writeIfNotExists(path.join(localesRoot, 'index.ts'), createLocalesIndexTemplate(locales));

	for (const locale of locales) {
		const localeDir = path.join(localesRoot, toPascalCase(locale));
		await fs.mkdir(localeDir, { recursive: true });
		await writeIfNotExists(path.join(localeDir, 'index.ts'), createLocaleTemplate());
	}
	console.log(
		"In bootstrap/index.ts, import { TranslationManager } from '#bootstrap/Localization' and call app.useTranslations(TranslationManager). Existing Bootstrap preserved."
	);

	console.log(`✅ Translation manager created: ${translationRoot}`);
}
