<script lang="ts">
  /**
   * ttsu-host acceptance-only control (VITE_DICTIONARY_ACCEPTANCE=1): reopen IndexedDB, read
   * the stored Blob and independently compute its byte length and SHA-256, offline.
   */
  import { buttonClasses } from '$lib/css-classes';
  import { sha256Hex } from '$lib/dictionaries/download';
  import { readArchive } from '$lib/dictionaries/storage';

  export let id: string;

  let result = '';

  async function verify() {
    result = 'Reading saved file…';
    try {
      const blob = await readArchive(id);
      if (!blob) {
        result = 'No saved file found';
        return;
      }
      result = `${blob.size} bytes · SHA-256 ${await sha256Hex(blob)}`;
    } catch (error: any) {
      result = `Verify failed: ${error?.message ?? error}`;
    }
  }
</script>

<div class="mt-3 border-t border-gray-400/40 pt-2 text-xs">
  <button class="{buttonClasses} border border-current" on:click={verify}>Verify saved file</button>
  {#if result}
    <div class="mt-1 break-all font-mono" data-testid="verify-result">{result}</div>
  {/if}
</div>
