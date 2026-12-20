/** Shared by the checker and formatter; preserve source order within each group. */
export function importOrder(source: string, kind: string): number {
	return /\.(?:css|scss|sass|less|styl)(?:$|[?#])/.test(source) || kind === 'side-effect' ? 2 : kind === 'type' ? 1 : 0;
}

export function scriptRegions(content: string, filename: string): Array<{ start: number; end: number }> {
	if (!filename.endsWith('.svelte')) return [{ start: 0, end: content.length }];
	return [...content.matchAll(/<!--[^]*?-->|<script\b[^>]*>([^]*?)<\/script\s*>/gi)].flatMap((match) => {
		if (match[1] === undefined) return [];
		const start = match.index! + match[0].indexOf('>') + 1;
		return [{ start, end: start + match[1].length }];
	});
}
