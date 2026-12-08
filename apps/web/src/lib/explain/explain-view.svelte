<script lang="ts">
  // Explain mode of the lookup sheet: the sentence's structure, grammar points with feedback,
  // a translation and follow-up questions. Everything shown comes from the `explain` log record.
  // All model output and book text render as text nodes (no {@html}).
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import type { Unsubscriber } from 'svelte/store';
  import './explain.css';
  import { skipKeyDownListener$ } from '$lib/data/store';
  import type { Passage } from '../lookup/passage.ts';
  import { init, records, type FoldedRecord } from '../sync/index.ts';
  import { recordDifferently, recordQa, recordVote, saveExplanation } from './actions.ts';
  import { askQuestion, differentlyQuestion, errorText, requestExplain } from './api.ts';
  import { bracketTokens } from './brackets.ts';
  import { explainKey } from './key.ts';
  import type { GrammarPoint } from './types.ts';
  import { EXPLAIN_TYPE, explainView, pointKey } from './view.ts';
  import { weakPoints } from './weak.ts';

  export let passage: Passage;
  export let book: string;
  export let backLabel: string;

  const dispatch = createEventDispatcher<{ back: void }>();
  const controller = new AbortController();
  // Captured once: a reply is only ever written under the key it was requested for.
  const key = explainKey(book, passage.sentence);

  let rows = new Map<string, FoldedRecord>();
  let unsubscribe: Unsubscriber | undefined;
  let loading = false;
  let error = '';
  let pendingVotes = new Set<string>();
  let pendingAlts = new Set<string>();
  let altErrors = new Map<string, string>();
  let question = '';
  let asking = false;
  let askError = '';

  $: view = explainView(rows.get(key));
  $: explanation = view.explanation;
  $: tokens = explanation ? bracketTokens(explanation.sentence, explanation.outline) : null;

  onMount(() => {
    skipKeyDownListener$.next(true);
    void start();
    return () => skipKeyDownListener$.next(false);
  });

  onDestroy(() => {
    controller.abort();
    unsubscribe?.();
  });

  const aborted = (e: unknown) => controller.signal.aborted || (e as Error)?.name === 'AbortError';

  async function start() {
    try {
      await init();
    } catch {
      // The log is unavailable; still try the server.
    }
    if (controller.signal.aborted) return;
    unsubscribe = records(EXPLAIN_TYPE).subscribe((r) => (rows = r));
    if (!explainView(rows.get(key)).explanation) await fetchExplanation();
  }

  async function fetchExplanation() {
    error = '';
    if (navigator.onLine === false) {
      error = 'Explain needs a connection.';
      return;
    }
    loading = true;
    try {
      const reply = await requestExplain(passage, weakPoints(rows, Date.now()), controller.signal);
      if (!controller.signal.aborted) await saveExplanation(key, book, passage.sentence, reply);
    } catch (e) {
      if (!aborted(e)) error = errorText(e);
    } finally {
      loading = false;
    }
  }

  async function vote(p: GrammarPoint, value: 1 | -1) {
    const k = pointKey(p);
    if (pendingVotes.has(k)) return;
    pendingVotes = new Set(pendingVotes).add(k);
    try {
      await recordVote(key, p, value);
    } catch {
      // Nothing to show: the vote simply did not change.
    } finally {
      pendingVotes.delete(k);
      pendingVotes = pendingVotes;
    }
  }

  async function explainDifferently(p: GrammarPoint) {
    const k = pointKey(p);
    if (!explanation || pendingAlts.has(k)) return;
    pendingAlts = new Set(pendingAlts).add(k);
    altErrors.delete(k);
    altErrors = altErrors;
    try {
      const reply = await askQuestion(
        {
          sentence: passage.sentence,
          before: passage.before,
          after: passage.after,
          explanation,
          thread: [],
          question: differentlyQuestion(p)
        },
        controller.signal
      );
      if (!controller.signal.aborted) await recordDifferently(key, p, reply.answer);
    } catch (e) {
      if (!aborted(e)) altErrors = new Map(altErrors).set(k, errorText(e));
    } finally {
      pendingAlts.delete(k);
      pendingAlts = pendingAlts;
    }
  }

  async function ask() {
    const q = question.trim();
    if (!q || asking || !explanation) return;
    asking = true;
    askError = '';
    try {
      const reply = await askQuestion(
        {
          sentence: passage.sentence,
          before: passage.before,
          after: passage.after,
          explanation,
          thread: view.qa,
          question: q
        },
        controller.signal
      );
      if (!controller.signal.aborted) {
        await recordQa(key, q, reply.answer, reply.grammar_ids);
        question = '';
      }
    } catch (e) {
      if (!aborted(e)) askError = errorText(e);
    } finally {
      asking = false;
    }
  }
</script>

<div class="explain">
  <div class="explain__top">
    <button type="button" class="explain__back" on:click={() => dispatch('back')}>‹ {backLabel}</button>
    <span class="explain__title">Explain</span>
  </div>

  <p class="explain__sentence" lang="ja" data-explain-sentence>
    {#if explanation && tokens}
      {#each tokens as t}
        {#if t.kind === 'text'}
          <span class:explain__core={t.core}>{t.text}</span>
        {:else}
          <span class={t.colour === 1 ? 'explain__br1' : 'explain__br2'}>{t.kind === 'open' ? '[' : ']'}</span>
        {/if}
      {/each}
    {:else}
      {explanation?.sentence ?? passage.sentence}
    {/if}
  </p>

  {#if explanation}
    <ul class="explain__outline" data-explain-outline>
      {#each explanation.outline as line}
        <li style:padding-left="{line.depth * 1.1}em">
          <span class="explain__chunk" lang="ja">{line.depth > 0 ? '← ' : ''}{line.text}</span>
          <span class="explain__gloss">{line.gloss}</span>
        </li>
      {/each}
    </ul>

    {#each explanation.grammar as p}
      {@const k = pointKey(p)}
      {@const v = view.votes.get(k)}
      <section class="explain__point" data-explain-point data-grammar-id={p.grammar_id}>
        <div class="explain__phead">
          <span><b lang="ja">{p.chunk}</b> · {p.name}</span>
          <span class="explain__votes">
            <button
              type="button"
              aria-label="Clear"
              aria-pressed={v === 1}
              disabled={pendingVotes.has(k)}
              on:click={() => vote(p, 1)}>👍</button
            >
            <button
              type="button"
              aria-label="Still unclear"
              aria-pressed={v === -1}
              disabled={pendingVotes.has(k)}
              on:click={() => vote(p, -1)}>👎</button
            >
          </span>
        </div>
        <div class="explain__pbody">{p.explain}</div>
        {#if view.differently.has(k)}
          <div class="explain__alt" data-explain-alt>
            <b>Explained differently</b>
            <div>{view.differently.get(k)}</div>
          </div>
        {:else if v === -1}
          <button
            type="button"
            class="explain__link"
            data-explain-differently
            disabled={pendingAlts.has(k)}
            on:click={() => explainDifferently(p)}
          >
            {pendingAlts.has(k) ? 'Explaining…' : 'Explain differently'}
          </button>
          {#if altErrors.get(k)}
            <p class="explain__error">{altErrors.get(k)}</p>
          {/if}
        {/if}
      </section>
    {/each}

    <p class="explain__translation">{explanation.translation}</p>

    {#each view.qa as turn}
      <div class="explain__q">{turn.q}</div>
      <div class="explain__a" data-explain-answer>{turn.a}</div>
    {/each}

    <form class="explain__ask" on:submit|preventDefault={ask}>
      <input
        type="text"
        data-explain-ask
        maxlength="500"
        placeholder={view.qa.length ? 'Ask another…' : 'Ask about this sentence…'}
        bind:value={question}
        disabled={asking}
      />
      <button type="submit" disabled={asking || !question.trim()}>{asking ? '…' : 'Ask'}</button>
    </form>
    {#if askError}
      <p class="explain__error" data-explain-ask-error>{askError}</p>
    {/if}
  {:else if loading}
    <div class="explain__loading" data-explain-loading>Breaking it down…</div>
  {:else if error}
    <p class="explain__error" data-explain-error>{error}</p>
    <button type="button" class="explain__retry" on:click={fetchExplanation}>Try again</button>
  {/if}
</div>
