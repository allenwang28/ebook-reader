<script lang="ts">
  /**
   * ttsu-host: Book Manager "Dictionaries" tab.
   * Local rows come from IndexedDB independently of the Fedora catalog request, so saved
   * dictionaries render immediately offline. Transfers live in the parent (`transfers`).
   */
  import { buttonClasses } from '$lib/css-classes';
  import { fetchCatalog } from '$lib/dictionaries/download';
  import { listSaved, type Pack } from '$lib/dictionaries/storage';
  import type { Transfer, Transfers } from '$lib/dictionaries/transfers';
  import { SERVER_NAME } from '$lib/server-name';
  import { onMount, type ComponentType } from 'svelte';

  export let transfers: Transfers;
  /** Bumped by the parent when a save commits, to re-read local rows. */
  export let savedVersion = 0;

  // Statically replaced by Vite, so normal builds drop the acceptance control's chunk entirely.
  let VerifySaved: ComponentType | undefined;
  if (import.meta.env.VITE_DICTIONARY_ACCEPTANCE === '1') {
    import('$lib/dictionaries/verify-saved.svelte').then((m) => (VerifySaved = m.default));
  }

  let saved: Pack[] | undefined;
  let localError = '';
  let catalog: Pack[] | undefined;
  let catalogState: 'loading' | 'ok' | 'unreachable' = 'loading';

  type Row = { id: string; saved?: Pack; offered?: Pack; transfer?: Transfer };

  async function loadSaved() {
    try {
      saved = await listSaved();
      localError = '';
    } catch (error: any) {
      saved = [];
      localError = `Couldn't read saved dictionaries: ${error?.message ?? error}`;
    }
  }

  async function loadCatalog() {
    catalogState = 'loading';
    try {
      catalog = await fetchCatalog();
      catalogState = 'ok';
    } catch {
      catalogState = 'unreachable';
    }
  }

  onMount(() => {
    loadSaved();
    loadCatalog();
  });

  $: if (savedVersion) loadSaved();

  $: rows = buildRows(saved ?? [], catalog ?? [], $transfers);

  function buildRows(local: Pack[], offered: Pack[], active: Record<string, Transfer>): Row[] {
    const byId = new Map<string, Row>();
    const row = (id: string) => byId.get(id) ?? byId.set(id, { id }).get(id)!;
    local.forEach((p) => (row(p.id).saved = p));
    offered.forEach((p) => (row(p.id).offered = p));
    Object.entries(active).forEach(([id, t]) => (row(id).transfer = t));
    // Saved dictionaries first, then the Fedora library.
    return [...byId.values()].sort((a, b) => +!!b.saved - +!!a.saved || a.id.localeCompare(b.id));
  }

  const mb = (n: number) => (n / 1_000_000).toFixed(1);
  const size = (n: number) => `${mb(n)} MB`;
  const direction = (p: Pack) => `${p.sourceLanguage.toUpperCase()} → ${p.targetLanguage.toUpperCase()}`;

  function download(pack: Pack, update: boolean) {
    transfers.start(pack, update);
  }
</script>

<div class="pb-8" data-testid="dictionaries-tab">
  <h2 class="mb-2 mt-2 text-lg font-medium">{SERVER_NAME} library</h2>

  {#if localError}
    <p class="mb-2 text-sm text-red-500">{localError}</p>
  {/if}

  {#if saved === undefined}
    <p class="text-sm opacity-60">Loading…</p>
  {:else}
    {#each rows as row (row.id)}
      {@const pack = row.transfer?.pack ?? row.offered ?? row.saved}
      {@const t = row.transfer}
      {@const updateOffered =
        !!row.saved && !!row.offered && row.offered.sha256 !== row.saved.sha256}
      {#if pack}
        <div class="mb-3 rounded border border-gray-400/40 p-3" data-pack-id={row.id}>
          <div class="flex flex-wrap items-baseline justify-between gap-x-4">
            <div class="font-medium">{(row.saved ?? pack).title}</div>
            <div class="text-sm opacity-70">{direction(pack)}</div>
          </div>

          {#if t && t.phase !== 'failed'}
            {#if row.saved}
              <div class="text-sm opacity-70">
                Saved {row.saved.revision} · updating to {t.pack.revision}
              </div>
            {/if}
            <div class="mt-2 text-sm" data-state={t.phase}>
              {#if t.phase === 'downloading'}
                Downloading · {mb(t.received)} of {size(t.pack.bytes)}
              {:else if t.phase === 'verifying'}
                Verifying…
              {:else}
                Saving…
              {/if}
            </div>
            <progress class="mt-1 w-full" value={t.received} max={t.pack.bytes} />
          {:else}
            {#if row.saved}
              <div class="text-sm opacity-70">
                {row.saved.revision} · {size(row.saved.bytes)}
              </div>
            {/if}
            {#if t?.phase === 'failed'}
              <div class="mt-2 text-sm text-red-500" data-state="failed">{t.message}</div>
              <button
                class="{buttonClasses} mt-2 border border-current"
                on:click={() => download(row.offered ?? t.pack, !!row.saved)}
              >
                {row.saved ? 'Retry update' : 'Retry download'}
              </button>
            {:else if updateOffered && row.saved && row.offered}
              <div class="mt-2 text-sm" data-state="update">
                Update available: {row.saved.revision} → {row.offered.revision} · {size(
                  row.offered.bytes
                )}
              </div>
              <button
                class="{buttonClasses} mt-2 border border-current"
                on:click={() => row.offered && download(row.offered, true)}>Update</button
              >
            {:else if row.saved}
              <div class="mt-2 text-sm font-medium" data-state="saved">
                Downloaded · On this device
              </div>
            {:else if row.offered}
              <div class="text-sm opacity-70">
                {row.offered.revision} · {size(row.offered.bytes)}
              </div>
              <button
                class="{buttonClasses} mt-2 border border-current"
                data-state="available"
                on:click={() => row.offered && download(row.offered, false)}
                >Download to device</button
              >
            {/if}
          {/if}

          {#if VerifySaved && row.saved}
            <svelte:component this={VerifySaved} id={row.id} />
          {/if}

          <details class="mt-2 text-xs opacity-60">
            <summary class="cursor-pointer">Attribution</summary>
            <p class="mt-1 break-words">{pack.attribution}</p>
          </details>
        </div>
      {/if}
    {/each}

    {#if catalogState === 'unreachable'}
      <p class="mt-2 text-sm opacity-70" data-state="unreachable">
        Connect to {SERVER_NAME} to browse dictionaries
      </p>
      <button class="{buttonClasses} mt-1 border border-current" on:click={loadCatalog}
        >Retry</button
      >
    {:else if catalogState === 'loading' && !rows.length}
      <p class="text-sm opacity-60">Checking {SERVER_NAME}…</p>
    {/if}
  {/if}
</div>
