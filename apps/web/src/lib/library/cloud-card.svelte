<script lang="ts">
  /**
   * ttsu-host: a Fedora book that isn't on this device, drawn in Book Manager's grid next to
   * ttsu's own cards. The cover comes from Fedora when reachable (and is cached in IndexedDB),
   * otherwise from that cache, otherwise a plain placeholder.
   */
  import { faImage } from '@fortawesome/free-regular-svg-icons';
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import Fa from 'svelte-fa';
  import { loadCover, saveCover } from './cache';
  import type { LibraryBook } from './list';
  import { SERVER_NAME } from '$lib/server-name';

  export let book: Extract<LibraryBook, { state: 'fedora' }>;
  export let state: 'fedora' | 'downloading' | 'needs-connection';
  /** Download progress 0..1 while `state` is 'downloading'. */
  export let fraction = 0;
  /** The last download of this book failed. */
  export let interrupted = false;
  /** Fedora answered the latest listing request, so the cover may be fetched. */
  export let reachable = false;
  /** Selection mode: cloud cards can't be selected. */
  export let dimmed = false;

  const dispatch = createEventDispatcher<{ click: void }>();

  $: coverUrl =
    book.source.kind === 'uploaded'
      ? `/api/file?title=${encodeURIComponent(book.source.entry.folder)}&slot=cover`
      : book.source.entry.cover && `/library/${book.source.entry.cover}`;
  $: bytes = book.source.entry.bytes;
  $: size = !bytes
    ? ''
    : bytes < 100_000
      ? ` · ${Math.max(1, Math.round(bytes / 1000))} KB`
      : ` · ${(bytes / 1_000_000).toFixed(1)} MB`;
  $: status =
    state === 'downloading'
      ? `Downloading… ${Math.round(fraction * 100)}%`
      : state === 'needs-connection'
        ? 'Needs connection'
        : interrupted
          ? 'Download interrupted, tap to retry'
          : `Tap to download${size}`;
  $: label = `${book.title}, ${
    state === 'needs-connection' ? 'needs connection' : `on ${SERVER_NAME}, tap to download`
  }`;

  const RADIUS = 22;
  const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

  let src = '';
  let fromFedora = false;
  let fetchedUrl: string | null = null;

  function show(blob: Blob) {
    if (src) URL.revokeObjectURL(src);
    // Fedora serves covers untyped; ttsu's own cards fall back to JPEG the same way.
    src = URL.createObjectURL(
      blob.type.startsWith('image/') ? blob : new Blob([blob], { type: 'image/jpeg' })
    );
  }

  async function fetchCover(url: string) {
    fetchedUrl = url;
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) return;
      const blob = await response.blob();
      if (!blob.size) return;
      fromFedora = true;
      show(blob);
      saveCover(book.key, blob).catch(() => undefined);
    } catch {
      // Keep the cached cover or the placeholder.
    }
  }

  $: if (reachable && coverUrl && coverUrl !== fetchedUrl) fetchCover(coverUrl);

  onMount(() => {
    loadCover(book.key)
      .then((blob) => {
        if (blob && !fromFedora) show(blob);
      })
      .catch(() => undefined);
  });

  onDestroy(() => {
    if (src) URL.revokeObjectURL(src);
  });
</script>

<div
  class="relative"
  data-card="cloud"
  data-title={book.title}
  data-state={state}
  class:opacity-50={dimmed}
>
  <button
    type="button"
    class="mdc-elevation--z1 relative block w-full overflow-hidden text-left"
    aria-label={label}
    aria-disabled={state === 'needs-connection' || dimmed}
    on:click={() => dispatch('click')}
  >
    <div class="aspect-w-2 aspect-h-3 relative">
      <div class="inline">
        <div
          class="h-full w-full bg-gray-500 text-5xl text-gray-300 sm:text-7xl"
          class:cover-remote={state !== 'needs-connection'}
          class:cover-offline={state === 'needs-connection'}
        >
          {#if src}
            <img
              class="relative h-full w-full object-cover"
              {src}
              alt="{book.title}_cover"
              on:error={() => (src = '')}
            />
          {:else}
            <Fa class="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2" icon={faImage} />
          {/if}
        </div>

        <div class="absolute inset-x-0 bottom-0">
          <div
            class="sm:h-21 h-16 bg-gray-800 bg-opacity-80 p-0.5 px-1.5 text-justify text-sm text-white sm:p-1.5 sm:text-base"
          >
            <span class="line-clamp-3">{book.title}</span>
          </div>
        </div>

        {#if state === 'downloading'}
          <div class="absolute inset-0 grid place-items-center bg-black/50" data-testid="download-ring">
            <svg class="h-14 w-14 -rotate-90" viewBox="0 0 56 56" aria-hidden="true">
              <circle cx="28" cy="28" r={RADIUS} fill="none" stroke-width="5" class="stroke-white/30" />
              <circle
                cx="28"
                cy="28"
                r={RADIUS}
                fill="none"
                stroke-width="5"
                stroke-linecap="round"
                class="stroke-white transition-all duration-300"
                stroke-dasharray={CIRCUMFERENCE}
                stroke-dashoffset={CIRCUMFERENCE * (1 - fraction)}
              />
            </svg>
            <span class="absolute text-xs font-semibold text-white">{Math.round(fraction * 100)}%</span>
          </div>
        {:else}
          <span
            class="absolute right-1.5 top-1.5 grid h-8 w-8 place-items-center rounded-full bg-white/95 text-gray-700 shadow"
            data-testid="cloud-badge"
            aria-hidden="true"
          >
            <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M7 18a5 5 0 0 1-.6-9.96A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9H7z" />
              <path d="M12 11v6m-2.5-2.5L12 17l2.5-2.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        {/if}
      </div>
    </div>
  </button>
  <div
    class="mt-1 min-h-8 text-xs leading-tight opacity-70"
    class:text-red-500={interrupted && state === 'fedora'}
    class:opacity-100={interrupted && state === 'fedora'}
  >
    {status}
  </div>
</div>

<style>
  .cover-remote {
    filter: grayscale(0.35) brightness(0.92);
  }
  .cover-offline {
    filter: grayscale(1) brightness(0.85);
    opacity: 0.7;
  }
</style>
