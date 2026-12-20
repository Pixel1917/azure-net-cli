import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { writeIfNotExists } from '../utils/fileUtils.js';

const hooks = {
	'hooks.server': `import { createServerHooks } from '@azure-net/kit/server';
import { app } from '#bootstrap';

export const { init, handle, handleFetch, handleError } = createServerHooks(app);
`,
	'hooks.client': `import { createClientHooks } from '@azure-net/kit/client';
import { app } from '#bootstrap';

export const { init, handleError } = createClientHooks(app);
`,
	hooks: `import { app } from '#bootstrap';

export const { reroute, transport } = app;
`
};

const layout = `<script lang="ts">
	import { app } from '#bootstrap';
	import type { Snippet } from 'svelte';

	app.register();
	const { children }: { children: Snippet } = $props();
</script>

{@render children()}
`;

export const installRuntime = async () => {
	for (const [name, source] of Object.entries(hooks)) {
		const existing = ['ts', 'js'].map((ext) => 'src/' + name + '.' + ext).find((file) => existsSync(file));
		if (!existing) await writeIfNotExists('src/' + name + '.ts', source);
		else if ((await readFile(existing, 'utf8')) !== source)
			console.log(`Preserved ${existing}. Merge these exports manually (use sequence for an existing handle):\n${source}`);
	}
	const file = 'src/routes/+layout.svelte';
	if (!(await writeIfNotExists(file, layout)) && !(await readFile(file, 'utf8')).includes('app.register()'))
		console.log(`In ${file}, merge into the instance script:

import { app } from '#bootstrap';

app.register();

Call app.register() synchronously during layout initialization, before resolving presenters.
Do not put it inside onMount, an effect, or a module script.`);
};
