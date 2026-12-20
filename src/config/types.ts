export type PackageManager = 'pnpm' | 'npm' | 'bun' | 'yarn';

export interface AzureNetConfig {
	appBoundaries?: readonly string[];
	defaultValidator?: string;
	packageManager?: PackageManager;
	runChecksBeforePush?: boolean;
}

export type ResolvedConfig = Required<AzureNetConfig>;
