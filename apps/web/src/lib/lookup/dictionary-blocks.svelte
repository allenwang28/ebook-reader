<script lang="ts" context="module">
  const PACK_LABELS: Record<string, string> = {
    'jitendex-en': 'Jitendex',
    'reikai-ja': '小学館例解学習国語',
    'jmdict-en': 'JMdict',
    'jmnedict-en': 'JMnedict'
  };

  export function packLabel(block: { packId: string; title: string }): string {
    return Object.hasOwn(PACK_LABELS, block.packId) ? PACK_LABELS[block.packId] : block.title;
  }
</script>

<script lang="ts">
  // A headword's dictionary blocks; a cross-ref record is followed by the word it points at.
  import DefinitionRecord from './definition-record.svelte';
  import type { Block } from './entry.ts';

  export let blocks: Block[];

  const refsAt = (block: Block, index: number) =>
    (block.crossRefs ?? []).filter((x) => x.recordIndex === index);
</script>

{#each blocks as block}
  <div class="lookup-sheet__dict">
    <div class="lookup-sheet__dname">{packLabel(block)}</div>
    {#each block.records as record, index}
      <DefinitionRecord {record} tags={block.tags} />
      {#each refsAt(block, index) as ref}
        <div class="lookup-sheet__xref">
          <div class="lookup-sheet__xref-word" lang="ja">⇨ {ref.target}</div>
          {#each ref.records as target}
            <DefinitionRecord record={target} tags={block.tags} />
          {/each}
        </div>
      {/each}
    {/each}
  </div>
{/each}
