# AzureNet CLI

The command-line companion to **AzureNetKit** for **SvelteKit 3**. Set up a project, generate features, and check your code against the Kit's conventions.

## Getting Started

Run these commands from your project root:

```sh
pnpm add -D @azure-net/cli
pnpm exec azure-net install fresh
```

Use `pnpm exec azure-net --help` to explore the available commands.

## Configuration

Create `azure-net.config.ts` in your project root to customize the CLI. All options are optional.

```ts
import { defineConfig } from '@azure-net/cli';

export default defineConfig({
	appBoundaries: ['Public', 'Admin'],
	defaultValidator: 'BaseValidator',
	packageManager: 'pnpm',
	runChecksBeforePush: true
});
```

> [!TIP]
> **[Read the AzureNetKit documentation](https://svelte.kit.azure-net.ru)** for guides, examples, and the full CLI reference.
