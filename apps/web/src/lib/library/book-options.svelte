<script lang="ts">
  /**
   * ttsu-host: touch options sheet for a book on this device (ttsu only has a desktop hover
   * delete). The parent decides whether removal is safe and passes back a warning if not.
   */
  import { createEventDispatcher } from 'svelte';
  import { SERVER_NAME } from '$lib/server-name';

  export let title: string;
  /** Fedora is being asked whether the book is safely stored there. */
  export let checking = false;
  /** Why the book can't be removed; empty while removal is still on offer. */
  export let warning = '';

  const dispatch = createEventDispatcher<{ remove: void; close: void }>();
  const rowClasses = 'block w-full border-t border-gray-200 px-1 py-3 text-left text-base';
</script>

<button
  type="button"
  tabindex="-1"
  aria-label="Dismiss"
  class="fixed inset-0 z-30 cursor-default bg-black/40"
  on:click={() => dispatch('close')}
/>
<div
  role="dialog"
  aria-modal="true"
  aria-label="Options for {title}"
  data-testid="book-options"
  class="fixed inset-x-0 bottom-0 z-30 bg-white px-4 pt-4 text-gray-800 shadow-2xl"
  style="padding-bottom: max(1rem, env(safe-area-inset-bottom))"
>
  <h3 class="mb-1 font-medium line-clamp-2">{title}</h3>
  {#if warning}
    <p class="mb-3 text-sm text-red-700" data-testid="remove-warning">{warning}</p>
    <button type="button" class={rowClasses} on:click={() => dispatch('close')}>Close</button>
  {:else}
    <p class="mb-3 text-sm text-gray-600">
      Removes the copy on this device. The book, your bookmark and stats stay on {SERVER_NAME}.
    </p>
    <button
      type="button"
      class="{rowClasses} text-red-700 disabled:opacity-60"
      disabled={checking}
      on:click={() => dispatch('remove')}
    >
      {checking ? `Checking ${SERVER_NAME}…` : 'Remove from this device'}
    </button>
    <button type="button" class={rowClasses} on:click={() => dispatch('close')}>Cancel</button>
  {/if}
</div>
