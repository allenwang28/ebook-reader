<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { pagePath } from '$lib/data/env';
  import { openPacks } from '$lib/lookup/pack.ts';
  import type { OpenPack } from '$lib/lookup/types.ts';
  import { init, records } from '$lib/sync/index.ts';
  import { recordReview, recordUndo, setSuspended } from '$lib/practice/actions.ts';
  import { nextCardText, pickFront } from '$lib/practice/card.ts';
  import type { Grade } from '$lib/practice/fsrs.ts';
  import PracticeCard from '$lib/practice/practice-card.svelte';
  import { buildQueue, dueCount, nextCardAt } from '$lib/practice/queue.ts';
  import {
    afterGrade,
    afterSuspend,
    afterUndo,
    current,
    lastAction,
    progress,
    startSession,
    syncSession,
    tally,
    type Session
  } from '$lib/practice/session.ts';
  import '$lib/practice/practice.css';

  let session: Session | null = null;
  let packs: OpenPack[] = [];
  let revealed = false;
  let pending = false;
  let error = '';
  let now = Date.now();
  let tick: ReturnType<typeof setInterval> | undefined;
  let destroyed = false;

  const wordRows = records('word');
  const rows = () => get(wordRows);

  onMount(async () => {
    try {
      await init();
      packs = (await openPacks().catch(() => null))?.packs ?? [];
    } catch {
      error = 'Could not open the saved words on this device.';
    }
    if (destroyed) return;
    now = Date.now();
    session = startSession(rows(), now);
    // Keeps "due again in …" and the done screen's next-card time current.
    tick = setInterval(() => (now = Date.now()), 30_000);
  });
  onDestroy(() => {
    destroyed = true;
    clearInterval(tick);
  });

  // A sync from another device: refresh the current card, or move on if it was reviewed,
  // suspended or unsaved there. Our own writes are applied by grade/undo/suspend instead.
  $: if (!pending) resync($wordRows);
  function resync(rows: typeof $wordRows) {
    if (!session) return;
    const next = syncSession(session, rows, Date.now());
    if (next === session) return;
    if (next.current?.key !== session.current?.key) revealed = false;
    session = next;
  }

  $: card = session ? current(session) : null;
  $: front = card ? pickFront(card.record, card.r) : null;
  $: stats = session ? progress(session) : null;
  $: undoable = session ? lastAction(session) : null;
  $: hint =
    card?.r.stepDueAt && card.r.stepDueAt > now
      ? `Due again in ${Math.max(1, Math.round((card.r.stepDueAt - now) / 60_000))} min, so it’s shown now rather than ending the session`
      : '';
  $: moreDue = session && !card ? dueCount(buildQueue($wordRows, now)) : 0;
  $: nextAt = session && !card ? nextCardAt($wordRows, now) : null;

  async function run(work: () => Promise<void>) {
    if (pending) return;
    pending = true;
    error = '';
    try {
      await work();
    } catch {
      error = 'Could not save that on this device. Try again.';
    } finally {
      pending = false;
    }
  }

  const grade = (g: Grade) =>
    run(async () => {
      if (!session || !card || !front) return;
      const id = await recordReview(card.key, g, front.itemId);
      now = Date.now();
      session = afterGrade(session, card.key, g, rows(), now, id);
      revealed = false;
    });

  const undo = () =>
    run(async () => {
      const last = session && lastAction(session);
      if (!session || !last) return;
      await recordUndo(last.key, last.reviewId);
      now = Date.now();
      session = afterUndo(session, rows(), now);
      revealed = false;
    });

  const suspend = () =>
    run(async () => {
      if (!session || !card) return;
      await setSuspended(card.key, true);
      now = Date.now();
      session = afterSuspend(session, card.key, rows(), now);
      revealed = false;
    });

  function again() {
    if (pending) return;
    error = '';
    now = Date.now();
    session = startSession(rows(), now);
    revealed = false;
  }

  $: tallies = session ? tally(session) : null;
</script>

<svelte:head><title>Practice</title></svelte:head>

<div class="practice writing-horizontal-tb">
  <div class="practice-top">
    <a class="practice-top__x" href="{pagePath}/manage" aria-label="Back to library">✕</a>
    <span class="practice-top__progress" data-practice-progress>
      {#if card && stats}
        {stats.done} / {stats.total}{stats.repeats > 0 ? ` · ${stats.repeats} repeat` : ''}
      {/if}
    </span>
    <span class="practice-top__right">
      <button
        type="button"
        class="practice-top__undo"
        data-practice-undo
        disabled={!undoable || pending}
        on:click={undo}>↶ Undo</button
      >
      <a class="practice-top__words" href="{pagePath}/practice/words">Words</a>
    </span>
  </div>
  {#if card && stats}
    <div class="practice-progress">
      <i style:width="{stats.total ? (100 * stats.done) / stats.total : 0}%" />
    </div>
  {/if}

  {#if error}<div class="practice-error" role="alert">{error}</div>{/if}

  {#if !session}
    <div class="practice-done"><p>Loading…</p></div>
  {:else if card && front}
    {#key card}
      <PracticeCard
        {card}
        {front}
        {revealed}
        {pending}
        {packs}
        {hint}
        on:show={() => (revealed = true)}
        on:grade={(e) => grade(e.detail)}
        on:suspend={suspend}
      />
    {/key}
  {:else}
    <div class="practice-done" data-practice-done>
      <div class="practice-done__big">✓</div>
      <h3>{stats && stats.done > 0 ? 'Done for today' : 'Nothing due'}</h3>
      {#if tallies}
        <div class="practice-done__tally">
          <span class="again">Again {tallies[1]}</span>
          <span class="hard">Hard {tallies[2]}</span>
          <span class="good">Good {tallies[3]}</span>
          <span class="easy">Easy {tallies[4]}</span>
        </div>
      {/if}
      {#if moreDue > 0}
        <p data-practice-next>Next card: Now</p>
      {:else if nextAt !== null}
        <p data-practice-next>Next card: {nextCardText(nextAt, now)}</p>
      {/if}
      <p><a href="{pagePath}/practice/words">Words</a></p>
    </div>
    <div class="practice-row">
      {#if moreDue > 0}
        <button
          type="button"
          class="practice-btn practice-btn--show"
          disabled={pending}
          on:click={again}>{Math.min(moreDue, 20)} more</button>
      {/if}
      <a class="practice-btn practice-btn--show" href="{pagePath}/manage">Back to library</a>
    </div>
  {/if}
</div>
