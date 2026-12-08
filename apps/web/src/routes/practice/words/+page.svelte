<script lang="ts">
  import { onMount } from 'svelte';
  import { pagePath } from '$lib/data/env';
  import { init, records } from '$lib/sync/index.ts';
  import { setSuspended } from '$lib/practice/actions.ts';
  import { dueText, expressionOf } from '$lib/practice/card.ts';
  import { replayed, savedAtMs } from '$lib/practice/queue.ts';
  import { isLeech } from '$lib/practice/replay.ts';
  import '$lib/practice/practice.css';

  const wordRows = records('word');
  let ready = false;
  let pending = new Set<string>();
  let error = '';
  let now = Date.now();

  onMount(async () => {
    await init().catch(() => undefined);
    now = Date.now();
    ready = true;
  });

  $: words = [...$wordRows.values()]
    .filter((record) => record.fields.saved?.value === true)
    .sort((a, b) => savedAtMs(b) - savedAtMs(a) || (a.key < b.key ? -1 : 1))
    .map((record) => {
      const r = replayed(record);
      const suspended = record.fields.suspended?.value === true;
      const bits = [dueText(r, now)];
      if (r.lapses) bits.push(`${r.lapses} lapse${r.lapses === 1 ? '' : 's'}`);
      if (isLeech(r)) bits.push('leech ⚑');
      if (suspended) bits.push('suspended');
      return { key: record.key, expression: expressionOf(record), suspended, text: bits.join(' · ') };
    });

  async function toggle(key: string, suspended: boolean) {
    if (pending.has(key)) return;
    pending = new Set(pending).add(key);
    error = '';
    try {
      await setSuspended(key, !suspended);
    } catch {
      error = 'Could not save that on this device. Try again.';
    } finally {
      pending.delete(key);
      pending = new Set(pending);
    }
  }
</script>

<svelte:head><title>Saved words</title></svelte:head>

<div class="practice writing-horizontal-tb">
  <div class="practice-top">
    <a class="practice-top__x" href="{pagePath}/practice" aria-label="Back to practice">‹</a>
    <h3 class="practice-top__title">Saved words</h3>
    <span />
  </div>
  {#if error}<div class="practice-error" role="alert">{error}</div>{/if}
  <div class="practice-words" data-practice-words>
    {#if ready && words.length === 0}
      <p class="practice-words__empty">No saved words yet. Tap a word while reading and save it.</p>
    {/if}
    {#each words as w (w.key)}
      <button
        type="button"
        class="practice-words__row"
        class:practice-words__row--suspended={w.suspended}
        title={w.suspended ? 'Tap to unsuspend' : 'Tap to suspend'}
        disabled={pending.has(w.key)}
        data-word={w.expression}
        on:click={() => toggle(w.key, w.suspended)}
      >
        <b lang="ja">{w.expression}</b><span data-word-state>{w.text}</span>
      </button>
    {/each}
  </div>
</div>
