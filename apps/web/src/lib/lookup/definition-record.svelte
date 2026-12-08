<script lang="ts">
  // One dictionary record: its definition tags, then one item per definition.
  import { mount } from './mount.ts';
  import { renderDefinitions, renderTags } from './render.ts';
  import type { TermRecord } from './types.ts';

  export let record: TermRecord;
  export let tags: Record<string, [string, string]>;

  // A structured-content definition may render to several nodes.
  $: items = record[5]
    .map((def) => renderDefinitions([def], document) as Node[])
    .filter((nodes) => nodes.length > 0);
</script>

<div class="lookup-sheet__record">
  {#if record[2]}
    <div use:mount={renderTags(record[2], tags, document)} />
  {/if}
  {#if items.length === 1}
    <div use:mount={items[0]} />
  {:else}
    <ol>
      {#each items as item}
        <li use:mount={item} />
      {/each}
    </ol>
  {/if}
</div>
