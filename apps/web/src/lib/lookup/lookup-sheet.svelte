<script lang="ts">
  import { createEventDispatcher, onDestroy, tick } from 'svelte';
  import './lookup-sheet.css';
  import DictionaryBlocks from './dictionary-blocks.svelte';
  import ExplainView from '../explain/explain-view.svelte';
  import { passageAround, type Passage } from './passage.ts';
  import { mount } from './mount.ts';
  import type { Entry, Headword } from './entry.ts';
  import { morae, pitchHighs } from './pitch.ts';
  import { renderDefinitions, renderTags } from './render.ts';
  import { savedWords, saveKey, setWordSaved } from './saves.ts';
  import type { TapResult } from './tap-controller.ts';
  import type { TermRecord } from './types.ts';

  export let result: TapResult | null;

  export let fontColor: string;

  export let backgroundColor: string;

  export let selectionBackgroundColor: string;

  const dispatch = createEventDispatcher<{ close: void }>();

  const PEEK = 0.4;
  const FULL = 0.85;
  const DOCK_ZONE = 0.45;
  const DISMISS_BELOW = 0.2;
  const TAP_SLOP_PX = 8;

  const NO_DICTIONARY = 'No dictionary yet — get one in Book Manager → Dictionaries';
  const OUTDATED = 'Your dictionaries need an update — update them in Book Manager → Dictionaries';

  let dock: 'top' | 'bottom' = 'bottom';
  let fraction = PEEK;
  let dragging = false;
  let drag: { startY: number; startFraction: number; moved: boolean } | undefined;
  let bodyEl: HTMLElement | undefined;
  let highlightStyleEl: HTMLStyleElement | undefined;
  let mode: 'word' | 'explain' = 'word';
  let passage: Passage | null = null;

  $: onResult(result);

  $: setHighlightColor(selectionBackgroundColor);

  onDestroy(() => {
    clearHighlight();
    highlightStyleEl?.remove();
  });

  async function onResult(r: TapResult | null) {
    mode = 'word';
    passage = null;
    if (!r) {
      clearHighlight();
      return;
    }
    fraction = PEEK;
    if (r.kind === 'entry') {
      const bottomZoneTop = window.innerHeight * (1 - DOCK_ZONE);
      dock = r.rect.bottom > bottomZoneTop ? 'top' : 'bottom';
      setHighlight(r.ranges);
    } else {
      dock = 'bottom';
      clearHighlight();
    }
    await tick();
    if (bodyEl) bodyEl.scrollTop = 0;
  }

  function setHighlight(ranges: Range[]) {
    const registry = (globalThis as any).CSS?.highlights;
    const HighlightCtor = (globalThis as any).Highlight;
    if (!registry || !HighlightCtor) return;
    registry.set('lookup', new HighlightCtor(...ranges));
  }

  function clearHighlight() {
    (globalThis as any).CSS?.highlights?.delete('lookup');
  }

  function setHighlightColor(color: string) {
    if (typeof document === 'undefined') return;
    const safe = color && CSS.supports('color', color) ? color : 'rgba(160, 160, 160, 0.4)';
    if (!highlightStyleEl) {
      highlightStyleEl = document.createElement('style');
      document.head.appendChild(highlightStyleEl);
    }
    highlightStyleEl.textContent = `::highlight(lookup) { background-color: ${safe}; }`;
  }

  function close() {
    dispatch('close');
  }

  function onHandleDown(e: PointerEvent) {
    if ((e.target as Element).closest('button')) return;
    drag = { startY: e.clientY, startFraction: fraction, moved: false };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  }

  function onHandleMove(e: PointerEvent) {
    if (!drag) return;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.abs(dy) <= TAP_SLOP_PX) return;
    drag.moved = true;
    dragging = true;
    // Bottom dock: dragging up grows the sheet. Top dock: dragging down grows it.
    const delta = (dock === 'bottom' ? -dy : dy) / window.innerHeight;
    fraction = Math.min(FULL, Math.max(0, drag.startFraction + delta));
  }

  function onHandleUp() {
    if (!drag) return;
    const { moved } = drag;
    drag = undefined;
    dragging = false;
    if (!moved) {
      fraction = fraction < FULL ? FULL : PEEK;
      return;
    }
    if (fraction < DISMISS_BELOW) {
      fraction = PEEK;
      close();
      return;
    }
    fraction = Math.abs(fraction - PEEK) <= Math.abs(fraction - FULL) ? PEEK : FULL;
  }

  function onHandleCancel() {
    if (drag?.moved) fraction = drag.startFraction;
    drag = undefined;
    dragging = false;
  }

  function onKeydown(e: KeyboardEvent) {
    if (result && e.key === 'Escape') close();
  }

  /** One item per definition (a structured-content definition may render to several nodes). */
  function definitionItems(record: TermRecord): Node[][] {
    return record[5]
      .map((def) => renderDefinitions([def], document) as Node[])
      .filter((nodes) => nodes.length > 0);
  }

  function tags(names: string | null, notes: Record<string, [string, string]>): Node[] {
    return renderTags(names, notes, document) as Node[];
  }

  function termTags(h: Headword): Node[] {
    const seen = new Set<string>();
    const out: Node[] = [];
    for (const block of h.blocks) {
      for (const record of block.records) {
        for (const name of (record[7] ?? '').split(' ')) {
          if (!name || seen.has(name)) continue;
          seen.add(name);
          out.push(...tags(name, block.tags));
        }
      }
    }
    return out;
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

  /** Names matched more text than the word (L_name > L): show what they matched, e.g. 村上. */
  function nameOutruns(e: Entry): boolean {
    return !!e.nameSurface && [...e.nameSurface].length > [...e.surface].length;
  }

  function kanjiStat(stats: Record<string, string>, key: string): string {
    return Object.hasOwn(stats, key) ? stats[key] : '';
  }

  function openExplain() {
    if (result?.kind !== 'entry' || !result.anchor) return;
    const { block, node, offset } = result.anchor;
    const p = passageAround(block, node, offset);
    if (!p.sentence) return;
    passage = p;
    mode = 'explain';
    // Bottom dock at full height keeps the Ask box above the iOS keyboard.
    dock = 'bottom';
    fraction = FULL;
    if (bodyEl) bodyEl.scrollTop = 0;
  }

  function closeExplain() {
    mode = 'word';
    fraction = PEEK;
  }

  function explainBackLabel(e: Entry): string {
    return e.headwords[0]?.expression ?? e.names[0]?.expression ?? e.surface;
  }

  function onSave(h: Headword, saved: boolean) {
    if (result?.kind !== 'entry') return;
    void setWordSaved(h, !saved, result.context).catch(() => undefined);
  }
</script>

<svelte:window on:keydown={onKeydown} />

{#if result}
  <div
    class="lookup-sheet writing-horizontal-tb fixed inset-x-0 z-20 flex flex-col"
    class:lookup-sheet--top={dock === 'top'}
    class:lookup-sheet--bottom={dock === 'bottom'}
    class:lookup-sheet--dragging={dragging}
    style:height="{fraction * 100}%"
    style:color={fontColor}
    style:background-color={backgroundColor}
    role="dialog"
    aria-label="Dictionary"
  >
    <div
      class="lookup-sheet__handle"
      style:order={dock === 'top' ? 2 : 0}
      on:pointerdown={onHandleDown}
      on:pointermove={onHandleMove}
      on:pointerup={onHandleUp}
      on:pointercancel={onHandleCancel}
    >
      <div class="lookup-sheet__grab" />
      <button type="button" class="lookup-sheet__close" aria-label="Close" on:click={close}>
        ×
      </button>
    </div>
    <div class="lookup-sheet__body" style:order={1} bind:this={bodyEl}>
      {#if result.kind === 'nodict'}
        <p class="lookup-sheet__message">{NO_DICTIONARY}</p>
      {:else if result.kind === 'outdated'}
        <p class="lookup-sheet__message">{OUTDATED}</p>
      {:else if result.kind === 'entry' && mode === 'explain' && passage}
        <!-- Keyed per result: a new tap or closing the sheet destroys the view and aborts its request. -->
        {#key result}
          <ExplainView
            {passage}
            book={result.context.book}
            backLabel={explainBackLabel(result.entry)}
            on:back={closeExplain}
          />
        {/key}
      {:else if result.kind === 'entry'}
        {#each result.entry.headwords as h}
          {@const saved = $savedWords.has(saveKey(h.expression, h.reading))}
          <section class="lookup-sheet__headword">
            <div class="lookup-sheet__line">
              <span class="lookup-sheet__lemma" lang="ja">{h.expression}</span>
              {#if h.reading && h.reading !== h.expression && h.pitches.length === 0}
                <span class="lookup-sheet__reading" lang="ja">{h.reading}</span>
              {/if}
              {#each h.pitches as position}
                <span class="lookup-sheet__pitch" lang="ja" title="Pitch accent [{position}]">
                  {#each pitchMorae(h, position) as m}
                    <span class:hi={m.high} class:drop={m.drop}>{m.mora}</span>
                  {/each}
                  <span class="lookup-sheet__pnum">[{position}]</span>
                </span>
              {/each}
              <button
                type="button"
                class="lookup-sheet__save"
                aria-pressed={saved}
                aria-label="Save {h.expression}"
                on:click|stopPropagation={() => onSave(h, saved)}
                on:pointerdown|stopPropagation
              >
                {saved ? '★ Saved' : '☆ Save'}
              </button>
            </div>
            <div class="lookup-sheet__meta">
              {#if h.frequency}
                <span class="lookup-tag lookup-sheet__freq">#{h.frequency.display}</span>
              {/if}
              <span use:mount={termTags(h)} />
            </div>
            {#if h.reasons.length > 0}
              <div class="lookup-sheet__reasons" lang="ja">
                {result.entry.surface} ← {h.expression} · {h.reasons.join(' · ')}
              </div>
            {/if}
            <DictionaryBlocks blocks={h.blocks} />
          </section>
        {/each}

        {#if result.anchor && result.context.sentence}
          <button
            type="button"
            class="lookup-sheet__explain"
            on:click|stopPropagation={openExplain}
            on:pointerdown|stopPropagation
          >
            Explain sentence
          </button>
        {/if}

        {#if result.entry.names.length > 0}
          <!-- Keyed per result so a disclosure the reader opened does not stay open on the next tap. -->
          {#key result}
            <details class="lookup-sheet__dict" open={!result.entry.names[0].collapsed}>
              <summary class="lookup-sheet__dname">
                {nameOutruns(result.entry) ? `Names · ${result.entry.nameSurface}` : 'Names'}
                ({result.entry.names.length})
              </summary>
              {#each result.entry.names as h}
                <section class="lookup-sheet__headword">
                  <div class="lookup-sheet__line">
                    <span class="lookup-sheet__lemma lookup-sheet__lemma--small" lang="ja"
                      >{h.expression}</span
                    >
                    {#if h.reading && h.reading !== h.expression}
                      <span class="lookup-sheet__reading" lang="ja">{h.reading}</span>
                    {/if}
                  </div>
                  {#each h.blocks as block}
                    {#each block.records as record}
                      {@const items = definitionItems(record)}
                      <div class="lookup-sheet__record">
                        {#if record[2]}
                          <div use:mount={tags(record[2], block.tags)} />
                        {/if}
                        {#each items as item}
                          <div use:mount={item} />
                        {/each}
                      </div>
                    {/each}
                  {/each}
                </section>
              {/each}
            </details>
          {/key}
        {/if}

        {#if result.entry.kanji.length > 0}
          <div class="lookup-sheet__dict">
            <div class="lookup-sheet__dname">Kanji</div>
            {#each result.entry.kanji as k}
              {@const stats = k[5] ?? {}}
              <div class="lookup-sheet__kanji">
                <span class="lookup-sheet__kchar" lang="ja">{k[0]}</span>
                <div class="lookup-sheet__kinfo">
                  <div>{k[4].join(' · ')}</div>
                  <div class="lookup-sheet__kreadings" lang="ja">
                    {[k[1], k[2]].filter(Boolean).join('　')}
                  </div>
                  <div>
                    {kanjiStat(stats, 'strokes') || '?'} strokes
                    {#if kanjiStat(stats, 'grade')}· grade {kanjiStat(stats, 'grade')}{/if}
                    {#if kanjiStat(stats, 'jlpt')}· JLPT N{kanjiStat(stats, 'jlpt')}{/if}
                  </div>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      {/if}
    </div>
  </div>
{/if}

<style>
  .lookup-sheet {
    max-height: 100%;
    box-shadow: 0 0 24px rgb(0 0 0 / 0.35);
    transition: height 0.18s ease-out;
    font-family: system-ui, sans-serif;
    font-size: 15px;
    line-height: 1.5;
  }

  .lookup-sheet--dragging {
    transition: none;
  }

  .lookup-sheet--bottom {
    bottom: 0;
    border-radius: 14px 14px 0 0;
    padding-bottom: env(safe-area-inset-bottom);
  }

  .lookup-sheet--top {
    top: 0;
    border-radius: 0 0 14px 14px;
    padding-top: env(safe-area-inset-top);
  }

  /* Top dock: the handle sits below the body, so give the headword room from the edge. */
  .lookup-sheet--top .lookup-sheet__body {
    padding-top: 0.75rem;
  }

  .lookup-sheet__handle {
    position: relative;
    flex: none;
    height: 2.25rem;
    touch-action: none;
    cursor: grab;
  }

  .lookup-sheet__grab {
    width: 38px;
    height: 4px;
    margin: 10px auto 0;
    border-radius: 2px;
    background: currentColor;
    opacity: 0.3;
  }

  .lookup-sheet__close {
    position: absolute;
    top: 0;
    right: 0.5rem;
    width: 2.25rem;
    height: 2.25rem;
    font-size: 1.4rem;
    line-height: 1;
    opacity: 0.6;
  }

  .lookup-sheet__body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0 0.9rem 1rem;
  }

  .lookup-sheet__message {
    margin: 0.5rem 0;
  }

  .lookup-sheet__headword + .lookup-sheet__headword {
    margin-top: 1rem;
    padding-top: 0.75rem;
    border-top: 2px solid rgb(128 128 128 / 0.35);
  }

  .lookup-sheet__line {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 0.75rem;
  }

  .lookup-sheet__save {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-left: auto;
    min-width: 44px;
    min-height: 44px;
    padding: 0 0.75rem;
    border: 1px solid rgb(128 128 128 / 0.45);
    border-radius: 999px;
    background: transparent;
    color: inherit;
    font-size: 0.85rem;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
  }

  .lookup-sheet__save[aria-pressed='true'] {
    background: rgb(128 128 128 / 0.22);
    border-color: currentColor;
    font-weight: 600;
  }

  .lookup-sheet__explain {
    display: block;
    width: 100%;
    min-height: 44px;
    margin: 1rem 0 0.25rem;
    border: 1px solid rgb(10 132 255 / 0.5);
    border-radius: 12px;
    background: rgb(10 132 255 / 0.15);
    color: inherit;
    font-size: 0.95rem;
    font-weight: 600;
    cursor: pointer;
  }
  .lookup-sheet__lemma {
    font: 600 1.75rem/1.1 'Noto Serif JP', 'Hiragino Mincho ProN', serif;
  }

  .lookup-sheet__lemma--small {
    font-size: 1.25rem;
  }

  .lookup-sheet__reading {
    font-size: 1rem;
    opacity: 0.85;
  }

  .lookup-sheet__pitch {
    display: inline-flex;
    font-size: 1rem;
  }

  .lookup-sheet__pitch span {
    padding: 2px 1px 0;
    border-top: 2px solid transparent;
  }

  .lookup-sheet__pitch .hi {
    border-top-color: currentColor;
  }

  .lookup-sheet__pitch .drop {
    border-right: 2px solid currentColor;
  }

  .lookup-sheet__pitch .lookup-sheet__pnum {
    border: 0;
    margin-left: 0.25rem;
    font-size: 0.75rem;
    opacity: 0.75;
  }

  .lookup-sheet__meta {
    margin: 0.5rem 0 0.25rem;
  }

  .lookup-sheet__reasons {
    margin: 0.15rem 0 0.5rem;
    font-size: 0.85rem;
    opacity: 0.8;
  }

  summary.lookup-sheet__dname {
    cursor: pointer;
  }

  .lookup-sheet__kanji {
    display: flex;
    gap: 0.75rem;
    align-items: flex-start;
  }

  .lookup-sheet__kanji + .lookup-sheet__kanji {
    margin-top: 0.5rem;
  }

  .lookup-sheet__kchar {
    font: 600 2.1rem/1 'Noto Serif JP', 'Hiragino Mincho ProN', serif;
  }

  .lookup-sheet__kinfo {
    font-size: 0.85rem;
  }

  .lookup-sheet__kreadings {
    opacity: 0.85;
  }
</style>
