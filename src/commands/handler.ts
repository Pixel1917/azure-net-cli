export const handler = (load: () => Promise<{ default: () => unknown }>) => async () => {
	const command = await load();
	await command.default();
};
