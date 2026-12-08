<script lang="ts">
  // Explain mode of the lookup sheet: the sentence's structure, grammar points with feedback,
  // a translation and follow-up questions. Everything shown comes from the `explain` log record.
  // All model output and book text render as text nodes (no {@html}).
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import { flip } from 'svelte/animate';
  import type { Unsubscriber } from 'svelte/store';
  import './explain.css';
  import { skipKeyDownListener$ } from '$lib/data/store';
  import type { Passage } from '../lookup/passage.ts';
  import { init, records, type FoldedRecord } from '../sync/index.ts';
  import { recordDifferently, recordQa, recordVote, saveExplanation } from './actions.ts';
  import { askQuestion, differentlyQuestion, errorText, requestExplain } from './api.ts';
  import { bracketTokens, focusOrder, inFocus } from './brackets.ts';
  import { explainKey } from './key.ts';
  import type { ExplainReply, GrammarPoint, QaTurn, StoredExplanation } from './types.ts';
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
  // What could not be written to the log (it is unavailable, or an entry would not fit) is kept
  // here for as long as the view is open; the log's own copy wins once it exists.
  let localExplanation: StoredExplanation | null = null;
  let localVotes = new Map<string, 1 | -1>();
  let localDifferently = new Map<string, string>();
  let localQa: QaTurn[] = [];

  $: view = explainView(rows.get(key));
  $: explanation = view.explanation ?? localExplanation;
  $: votes = new Map([...view.votes, ...localVotes]);
  $: differently = new Map([...view.differently, ...localDifferently]);
  $: qa = [...view.qa, ...localQa];
  $: bracketed = explanation ? bracketTokens(explanation.sentence, explanation.outline) : null;
  // The tapped bracket: its grammar points move to the top of the list.
  let focused: number | null = null;
  $: focus = focused !== null ? (bracketed?.brackets[focused] ?? null) : null;
  // Keyed by position in the model's list: two points can share a chunk and grammar id.
  $: points = explanation
    ? focusOrder(
        explanation.sentence,
        explanation.grammar.map((p, i) => ({ ...p, i })),
        focus
      )
    : [];

  /** Whether bracket `inner` lies within bracket `outer` (or is it). */
  const inside = (inner: number, outer: number) => {
    const a = bracketed?.brackets[inner];
    const b = bracketed?.brackets[outer];
    return !!a && !!b && b.start <= a.start && a.end <= b.end;
  };

  /** Taps on the sentence: a bracket (or text inside one) toggles focus on the innermost one. */
  function tapSentence(e: MouseEvent) {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-bracket]');
    const b = el ? Number(el.dataset.bracket) : null;
    focused = b === null || b === focused ? null : b;
  }

  onMount(() => {
    const skipped = skipKeyDownListener$.getValue();
    skipKeyDownListener$.next(true);
    void start();
    // Only undo what this view did: a dialog underneath may still want the keys.
    return () => {
      if (!skipped) skipKeyDownListener$.next(false);
    };
  });

  onDestroy(() => {
    controller.abort();
    unsubscribe?.();
  });

  // The app compiles with `immutable`: a Set or Map must be replaced, not mutated, to re-render.
  function without<T extends Set<string> | Map<string, unknown>>(c: T, k: string): T {
    const copy = (c instanceof Set ? new Set(c) : new Map(c)) as T;
    copy.delete(k);
    return copy;
  }

  /** Waits for a log write; if it fails, keeps the result on screen instead. */
  const keep = (write: Promise<void>, fallback: () => void) => write.catch(fallback);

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
    let reply: ExplainReply;
    try {
      reply = await requestExplain(passage, weakPoints(rows, Date.now()), controller.signal);
      if (controller.signal.aborted) return;
      localExplanation = { ...reply, book, sentence: passage.sentence };
    } catch (e) {
      if (!aborted(e)) error = errorText(e);
      return;
    } finally {
      loading = false;
    }
    try {
      await saveExplanation(key, book, passage.sentence, reply);
    } catch {
      // Not saved: it shows from localExplanation until the view closes.
    }
  }

  async function vote(p: GrammarPoint, value: 1 | -1) {
    const k = pointKey(p);
    if (pendingVotes.has(k)) return;
    pendingVotes = new Set(pendingVotes).add(k);
    try {
      await recordVote(key, p, value);
      localVotes = without(localVotes, k);
    } catch {
      localVotes = new Map(localVotes).set(k, value);
    } finally {
      pendingVotes = without(pendingVotes, k);
    }
  }

  async function explainDifferently(p: GrammarPoint) {
    const k = pointKey(p);
    if (!explanation || pendingAlts.has(k)) return;
    pendingAlts = new Set(pendingAlts).add(k);
    altErrors = without(altErrors, k);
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
      if (!controller.signal.aborted) await keep(recordDifferently(key, p, reply.answer), () => {
        localDifferently = new Map(localDifferently).set(k, reply.answer);
      });
    } catch (e) {
      if (!aborted(e)) altErrors = new Map(altErrors).set(k, errorText(e));
    } finally {
      pendingAlts = without(pendingAlts, k);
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
          thread: qa,
          question: q
        },
        controller.signal
      );
      if (!controller.signal.aborted) {
        await keep(recordQa(key, q, reply.answer, reply.grammar_ids), () => {
          localQa = [...localQa, { q, a: reply.answer }];
        });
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

  <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-noninteractive-element-interactions -->
  <p class="explain__sentence" lang="ja" data-explain-sentence on:click={bracketed ? tapSentence : undefined}>
    {#if explanation && bracketed}
      {#each bracketed.tokens as t}
        {#if t.kind === 'text'}
          <span
            class:explain__core={t.core}
            class:explain__focus={focused !== null && t.bracket !== null && bracketed.brackets[focused] && inside(t.bracket, focused)}
            data-bracket={t.bracket ?? undefined}>{t.text}</span
          >
        {:else}
          <span
            class={t.colour === 1 ? 'explain__br1' : 'explain__br2'}
            class:explain__brfocus={t.bracket === focused}
            data-bracket={t.bracket}>{t.kind === 'open' ? '[' : ']'}</span
          >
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

    {#each points as p (p.i)}
      {@const k = pointKey(p)}
      {@const v = votes.get(k)}
      <section
        class="explain__point"
        class:explain__hit={focus && explanation && inFocus(explanation.sentence, p.chunk, focus)}
        data-explain-point
        data-grammar-id={p.grammar_id}
        animate:flip={{ duration: 200 }}
      >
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
        {#if differently.has(k)}
          <div class="explain__alt" data-explain-alt>
            <b>Explained differently</b>
            <div>{differently.get(k)}</div>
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

    {#each qa as turn}
      <div class="explain__q">{turn.q}</div>
      <div class="explain__a" data-explain-answer>{turn.a}</div>
    {/each}

    <form class="explain__ask" on:submit|preventDefault={ask}>
      <input
        type="text"
        data-explain-ask
        maxlength="500"
        placeholder={qa.length ? 'Ask another…' : 'Ask about this sentence…'}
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
