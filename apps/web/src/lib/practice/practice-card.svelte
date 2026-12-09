<script lang="ts">
  // One practice card: the front sentence, and after "Show" the back with dictionaries and grades.
  import { createEventDispatcher } from 'svelte';
  import '../lookup/lookup-sheet.css';
  import DictionaryBlocks, { packLabel } from '../lookup/dictionary-blocks.svelte';
  import { lookupExact, type Headword } from '../lookup/entry.ts';
  import { morae, pitchHighs } from '../lookup/pitch.ts';
  import type { OpenPack } from '../lookup/types.ts';
  import {
    expressionOf,
    formatInterval,
    lookedUpAgain,
    otherSentences,
    previewMs,
    sourcesOf,
    type Front
  } from './card.ts';
  import type { Grade } from './fsrs.ts';
  import type { WordCard } from './queue.ts';
  import { applyGrade, isLeech } from './replay.ts';

  export let card: WordCard;
  export let front: Front;
  export let revealed: boolean;
  export let pending: boolean;
  export let packs: OpenPack[];
  /** Shown above the Show button when this card was served ahead of its due time. */
  export let hint = '';

  const dispatch = createEventDispatcher<{ show: void; grade: Grade; suspend: void }>();
  const GRADES: { grade: Grade; label: string; cls: string }[] = [
    { grade: 1, label: 'Again', cls: 'again' },
    { grade: 2, label: 'Hard', cls: 'hard' },
    { grade: 3, label: 'Good', cls: 'good' },
    { grade: 4, label: 'Easy', cls: 'easy' }
  ];

  $: expression = expressionOf(card.record);
  $: reading =
    String(card.record.fields.reading?.value ?? '') || (card.key.split('\0')[1] ?? '');
  $: entry = revealed ? lookupExact(expression, reading, packs).catch(() => null) : null;
  $: gloss = glossSnapshot(card);
  $: sources = sourcesOf(card.record);
  $: againCount = lookedUpAgain(card.record);
  $: others = otherSentences(card.record, front);
  $: shownAt = revealed ? Date.now() : 0;
  $: previews = revealed
    ? GRADES.map(({ grade }) =>
        formatInterval(previewMs(applyGrade(card.r, grade, shownAt, front.itemId, 'preview'), shownAt))
      )
    : [];

  function glossSnapshot(c: WordCard): { dictionary: string; text: string }[] {
    const value = c.record.fields.gloss?.value;
    return Array.isArray(value)
      ? value.filter((g) => g && typeof g.text === 'string' && g.text)
      : [];
  }

  function pitchMorae(h: Headword, position: number) {
    const kana = h.reading || h.expression;
    const highs = pitchHighs(kana, position);
    return morae(kana).map((mora, i) => ({
      mora,
      high: highs[i],
      drop: highs[i] && (i === highs.length - 1 ? position === highs.length : !highs[i + 1])
    }));
  }

  function ago(ms: number): string {
    const days = Math.floor((Date.now() - ms) / 86_400_000);
    return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
  }

  $: parts = front.mark
    ? [
        front.sentence.slice(0, front.mark[0]),
        front.sentence.slice(front.mark[0], front.mark[1]),
        front.sentence.slice(front.mark[1])
      ]
    : [front.sentence, '', ''];
</script>

<div class="practice-card__body" class:practice-card__body--back={revealed}>
  <div class="practice-card__sentence" lang="ja" data-practice-front>
    {parts[0]}{#if parts[1]}<mark>{parts[1]}</mark>{/if}{parts[2]}
  </div>
  {#if front.wordBelow}
    <div class="practice-card__below" lang="ja">{expression}</div>
  {/if}

  {#if revealed}
    <div class="practice-card__back lookup-sheet" data-practice-back>
      {#await entry}
        <div class="practice-card__line">
          <span class="practice-card__lemma" lang="ja">{expression}</span>
          {#if reading && reading !== expression}<span class="practice-card__reading" lang="ja">{reading}</span>{/if}
        </div>
      {:then h}
        <div class="practice-card__line">
          <span class="practice-card__lemma" lang="ja">{expression}</span>
          {#if reading && reading !== expression && !h?.pitches.length}
            <span class="practice-card__reading" lang="ja">{reading}</span>
          {/if}
          {#if h}
            {#each h.pitches as position}
              <span class="practice-card__pitch" lang="ja" title="Pitch accent [{position}]">
                {#each pitchMorae(h, position) as m}
                  <span class:hi={m.high} class:drop={m.drop}>{m.mora}</span>
                {/each}
                <span class="practice-card__pnum">[{position}]</span>
              </span>
            {/each}
          {/if}
        </div>
        {#if h}
          <div data-practice-dict><DictionaryBlocks blocks={h.blocks} /></div>
        {:else if gloss.length}
          {#each gloss as g}
            <div class="lookup-sheet__dict" data-practice-dict>
              <div class="lookup-sheet__dname">{packLabel({ packId: g.dictionary, title: g.dictionary })}</div>
              <div class="practice-card__gloss">{g.text}</div>
            </div>
          {/each}
        {:else}
          <div class="practice-card__none">No dictionary entry</div>
        {/if}
      {/await}

      {#if sources.length || againCount > 0}
        <div class="practice-card__ctx">
          {#each sources as s, i}{i ? ' · ' : ''}{s.app === 'video' ? '🎬' : s.app === 'vn' ? 'VN' : '📖'} {s.title}, {ago(s.lastAt)}{/each}{#if againCount > 0}{sources.length ? ' · ' : ''}Looked up again {againCount}×{/if}
        </div>
      {/if}
      {#if others.length}
        <details class="practice-card__others">
          <summary>Other sentences ({others.length})</summary>
          {#each others as s}<p lang="ja">{s}</p>{/each}
        </details>
      {/if}
      <div class="practice-card__foot">
        {#if isLeech(card.r)}<span class="practice-card__leech" title="Lapsed {card.r.lapses} times">⚑ Leech</span>{/if}
        <button type="button" class="practice-card__suspend" disabled={pending} on:click={() => dispatch('suspend')}>
          Suspend
        </button>
      </div>
    </div>
  {/if}
</div>

{#if revealed}
  <div class="practice-grades">
    {#each GRADES as g, i}
      <button
        type="button"
        class="practice-btn practice-btn--{g.cls}"
        data-grade={g.grade}
        disabled={pending}
        on:click={() => dispatch('grade', g.grade)}
      >
        {g.label}<small>{previews[i]}</small>
      </button>
    {/each}
  </div>
{:else}
  {#if hint}<div class="practice-card__hint">{hint}</div>{/if}
  <div class="practice-row">
    <button type="button" class="practice-btn practice-btn--show" data-practice-show on:click={() => dispatch('show')}>
      Show
    </button>
  </div>
{/if}
