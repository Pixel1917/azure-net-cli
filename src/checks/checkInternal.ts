import { runCheck, type CheckOptions } from './core/CheckRunner.js';
export default async function checkInternal(options: CheckOptions = {}): Promise<void> {
	await runCheck('internal', options);
}
