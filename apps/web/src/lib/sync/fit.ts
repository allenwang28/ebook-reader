/** The longest code-point prefix of `text` for which `fits` is true ('' when none is). */
export function fitString(text: string, fits: (candidate: string) => boolean): string {
	if (fits(text)) return text;
	const chars = Array.from(text);
	let lo = 0,
		hi = chars.length - 1;
	while (lo < hi) {
		const mid = Math.ceil((lo + hi) / 2);
		if (fits(chars.slice(0, mid).join(''))) lo = mid;
		else hi = mid - 1;
	}
	return chars.slice(0, lo).join('');
}
