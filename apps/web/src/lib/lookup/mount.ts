/** Svelte action: shows DOM nodes built by render.ts (never via innerHTML). */
export function mount(el: HTMLElement, nodes: unknown[]) {
	const set = (n: unknown[]) => el.replaceChildren(...(n as Node[]));
	set(nodes);
	return { update: set };
}
