<script lang="ts">
  import { goto } from '$app/navigation';
  import { faUpload } from '@fortawesome/free-solid-svg-icons';
  import BookCardList from '$lib/components/book-card/book-card-list.svelte';
  import type { BookCardProps } from '$lib/components/book-card/book-card-props';
  import BookManagerHeader from '$lib/components/book-card/book-manager-header.svelte';
  import BookExportDialog from '$lib/components/book-export/book-export-dialog.svelte';
  import ConfirmDialog from '$lib/components/confirm-dialog.svelte';
  import ExternalReadDialog from '$lib/components/external-read-dialog.svelte';
  import LogReportDialog from '$lib/components/log-report-dialog.svelte';
  import { mergeEntries } from '$lib/components/merged-header-icon/merged-entries';
  import MessageDialog from '$lib/components/message-dialog.svelte';
  import { preFilteredTitlesForStatistics$ } from '$lib/components/statistics/statistics-types';
  import { buttonClasses, pxScreen } from '$lib/css-classes';
  import type { BooksDbBookmarkData } from '$lib/data/database/books-db/versions/books-db';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { pagePath } from '$lib/data/env';
  import { logger } from '$lib/data/logger';
  import { SortDirection, type SortOption } from '$lib/data/sort-types';
  import { ApiStorageHandler } from '$lib/data/storage/handler/api-handler';
  import { getStorageHandler } from '$lib/data/storage/storage-handler-factory';
  import { StorageDataType, StorageKey } from '$lib/data/storage/storage-types';
  import { storageSource$ } from '$lib/data/storage/storage-view';
  import {
    booklistSortOptions$,
    cacheStorageData$,
    confirmStatisticsDeletion$,
    database,
    fileCountData$,
    hideExternalReadHint$,
    isOnline$,
    keepLocalStatisticsOnDeletion$,
    lastExportedTarget$,
    lastExportedTypes$,
    readingGoalsMergeMode$,
    replicationSaveBehavior$,
    showExternalPlaceholder$,
    statisticsMergeMode$
  } from '$lib/data/store';
  import { cloneMutateSet } from '$lib/functions/clone-mutate-set';
  import { getDropEventFiles } from '$lib/functions/file-dom/get-drop-event-files';
  import { inputFile } from '$lib/functions/file-dom/input-file';
  import { formatPageTitle } from '$lib/functions/format-page-title';
  import { keyBy } from '$lib/functions/key-by';
  import { handleErrorDuringReplication } from '$lib/functions/replication/error-handler';
  import { importBackup, importData, replicateData } from '$lib/functions/replication/replicator';
  import { throwIfAborted } from '$lib/functions/replication/replication-error';
  import {
    replicationProgress$,
    executeReplicate$,
    type ReplicationProgress
  } from '$lib/functions/replication/replication-progress';
  import { pluralize } from '$lib/functions/utils';
  import { reduceToEmptyString } from '$lib/functions/rxjs/reduce-to-empty-string';
  import pLimit from 'p-limit';
  import { combineLatest, map, Observable, share, Subject, switchMap, takeUntil } from 'rxjs';
  import { onDestroy, onMount, tick } from 'svelte';
  import { flushLookups, startLookupFlushTriggers } from '$lib/lookup/record.ts';
  import { configureSync, init, startSyncTriggers } from '$lib/lookup/saves.ts';
  import Fa from 'svelte-fa';
  import DictionaryTab from '$lib/dictionaries/dictionary-tab.svelte';
  import { downloadPack } from '$lib/dictionaries/download';
  import { dictionariesSavedVersion, savePack } from '$lib/dictionaries/storage';
  import { createTransfers } from '$lib/dictionaries/transfers';
  import BookOptions from '$lib/library/book-options.svelte';
  import {
    addPendingUpload,
    listPendingUploads,
    loadListing,
    removePendingUpload,
    saveListing
  } from '$lib/library/cache';
  import CloudCard from '$lib/library/cloud-card.svelte';
  import { downloadDropped, downloadUploaded, type LibraryDownloadDeps } from '$lib/library/download';
  import { fetchListing, mergeLibrary, type FedoraListing, type LibraryBook } from '$lib/library/list';
  import { SERVER_NAME } from '$lib/server-name';
  import { saveUploadedBook } from '$lib/library/save';
  import { DownloadError, fetchWithIdleTimeout, sha256Hex } from '$lib/dictionaries/download';
  import { flushPendingUploads, uploadOrQueue, type UploadDeps } from '$lib/library/upload';
  import type { ReplicationContext } from '$lib/functions/replication/replication-progress';

  let managerTab: 'books' | 'dictionaries' = 'books';
  const dictionaryTransfers = createTransfers({
    downloadPack: (pack, onProgress) => downloadPack(pack, onProgress),
    savePack,
    requestPersist: () => {
      navigator.storage?.persist?.().catch(() => undefined);
    }
  });

  $: if (managerTab !== 'books') selectMode = false;

  const booksAreLoading$ = database.listLoading$.pipe(map((isLoading) => isLoading));

  const bookCards$: Observable<BookCardProps[]> = combineLatest([
    database.dataList$,
    database.bookmarks$,
    booklistSortOptions$
  ]).pipe(
    map(([dataList, bookmarks]) => {
      const sortProp = $booklistSortOptions$[$storageSource$];
      const isTitleSort = sortProp.property === 'title';

      if ($storageSource$ === StorageKey.BROWSER) {
        const bookmarkMap = keyBy(bookmarks, 'dataId');

        return [
          ...dataList
            .filter((d) => $showExternalPlaceholder$ || !d.isPlaceholder)
            .map((d) => ({
              ...d,
              ...bookmarkToProgress(bookmarkMap.get(d.id))
            }))
            .sort((card1: BookCardProps, card2: BookCardProps) =>
              sortBookCards(card1, card2, sortProp, isTitleSort)
            )
        ];
      }

      return [
        ...dataList.sort((card1: BookCardProps, card2: BookCardProps) =>
          sortBookCards(card1, card2, sortProp, isTitleSort)
        )
      ];
    }),
    share()
  );

  const currentBookId$ = database.lastItem$.pipe(
    map((item) => item?.dataId),
    share()
  );

  let selectedBookIds: ReadonlySet<number> = new Set();
  let selectMode = false;
  let cancelToken = new AbortController();
  let cancelSignal = cancelToken.signal;
  let cancelTooltip = '';
  let replicationProgress = 0;
  let replicationToProgress = 0;
  let replicationProgressRemaining = '~ ??:??:??';
  let replicationDone = new Subject<void>();
  let progressBase = 0;
  let executionStart: number;

  $: {
    if (!selectMode) {
      selectedBookIds = new Set();
    }
  }

  onDestroy(() => dialogManager.dialogs$.next([]));

  const replicateToFedora = (ctx: ReplicationContext, signal?: AbortSignal) =>
    replicateData(
      getStorageHandler(window, StorageKey.BROWSER, ''),
      getStorageHandler(window, StorageKey.GDRIVE, '', false, false),
      false,
      [ctx],
      [StorageDataType.DATA],
      signal
    );
  const fedoraUploadDeps: UploadDeps = {
    findLocalBook: (title) => database.getDataByTitle(title),
    replicateToFedora: (ctx) => replicateToFedora(ctx),
    addPending: addPendingUpload,
    removePending: removePendingUpload,
    listPending: listPendingUploads
  };
  // Fedora library: one owner for the listing. Fetched on mount, when the tab becomes visible,
  // when the device reports online and on Retry; the last good copy is cached for offline.
  // The grid, the counts and Remove all read it.
  const fedoraListDeps = {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
    now: () => Date.now()
  };
  let fedoraListing: FedoraListing | null = null;
  /** Whether the latest listing request succeeded; null before the first one settles. */
  let fedoraReachable: boolean | null = null;
  /** A listing request or the cached listing has settled, so an empty grid is really empty. */
  let fedoraListSettled = false;
  let fedoraRefresh: Promise<FedoraListing | null> | null = null;

  /** Fetches the listing now (sharing a request already in flight); null if unreachable. */
  function refreshFedora(): Promise<FedoraListing | null> {
    fedoraRefresh ??= fetchListing(fedoraListDeps)
      .then((listing) => {
        fedoraListing = listing;
        fedoraReachable = true;
        saveListing(listing).catch(() => undefined);
        return listing;
      })
      .catch(() => {
        fedoraReachable = false;
        return null;
      })
      .finally(() => {
        fedoraListSettled = true;
        fedoraRefresh = null;
      });
    return fedoraRefresh;
  }

  /** Distinct titles on Fedora (from the cached copy while offline). */
  $: fedoraBookCount = fedoraListing ? mergeLibrary([], fedoraListing).length : null;

  /** Real books in this browser (not ttsu's external placeholders), whichever source is shown. */
  let browserBookCount = 0;
  let browserCountRun = 0;
  $: if ($bookCards$) countBrowserBooks($storageSource$ === StorageKey.BROWSER ? $bookCards$ : null);

  async function countBrowserBooks(browserCards: BookCardProps[] | null) {
    const run = ++browserCountRun;
    let count = 0;
    if (browserCards) {
      count = browserCards.filter((card) => !card.isPlaceholder).length;
    } else {
      // Another source is shown, so walk this browser's books (only while it stays selected).
      try {
        const db = await database.db;
        let cursor = await db.transaction('data').store.openCursor();
        for (; cursor; cursor = await cursor.continue()) if (cursor.value.elementHtml) count += 1;
      } catch {
        return;
      }
    }
    if (run === browserCountRun) browserBookCount = count;
  }

  let pendingUploadTitles: ReadonlySet<string> = new Set();

  function refreshPendingUploads() {
    listPendingUploads()
      .then((titles) => (pendingUploadTitles = new Set(titles)))
      .catch(() => undefined);
  }

  async function flushFedoraUploads() {
    if (replicationToProgress) return;
    const uploaded = await flushPendingUploads(fedoraUploadDeps).catch(() => 0);
    refreshPendingUploads();
    if (uploaded) refreshFedora();
  }

  function reconnectFedora() {
    refreshFedora();
    flushFedoraUploads();
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'visible') reconnectFedora();
  }

  onMount(() => {
    loadListing()
      .then((cached) => {
        if (cached && !fedoraListing) {
          fedoraListing = cached;
          fedoraListSettled = true;
        }
      })
      .catch(() => undefined);
    refreshPendingUploads();
    reconnectFedora();
    window.addEventListener('online', reconnectFedora);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('online', reconnectFedora);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  });

  type CloudBook = Extract<LibraryBook, { state: 'fedora' }>;

  $: isBrowserSource = $storageSource$ === StorageKey.BROWSER;
  // Cloud cards only beside the Browser list, and only once that list has loaded.
  $: cloudBooks =
    isBrowserSource && $bookCards$ && !$booksAreLoading$
      ? mergeLibrary(
          $bookCards$.map(({ id, title }) => ({ id, title })),
          fedoraListing
        ).filter((book): book is CloudBook => book.state === 'fedora')
      : [];

  const libraryDownloadDeps: LibraryDownloadDeps = {
    fetch: (input, init) => fetch(input, init),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    fetchWithIdleTimeout,
    sha256Hex,
    DownloadError
  };
  /** The one download allowed at a time. */
  let cloudDownload: { key: string; title: string; fraction: number } | null = null;
  let interruptedKeys: ReadonlySet<string> = new Set();
  let libraryToast = '';
  let libraryToastTimer: ReturnType<typeof setTimeout> | undefined;

  function showLibraryToast(message: string) {
    libraryToast = message;
    clearTimeout(libraryToastTimer);
    libraryToastTimer = setTimeout(() => (libraryToast = ''), 4000);
  }

  onMount(() => {
    void flushLookups();
    const stopLookups = startLookupFlushTriggers();
    configureSync({ migrateLegacy: true });
    void init().catch(() => undefined);
    const stopSaves = startSyncTriggers();
    return () => {
      stopLookups();
      stopSaves();
    };
  });

  onDestroy(() => clearTimeout(libraryToastTimer));

  /** This browser's handler with the user's save and merge settings, as ttsu's imports use. */
  const browserSaveHandler = () =>
    getStorageHandler(
      window,
      StorageKey.BROWSER,
      '',
      true,
      $cacheStorageData$,
      $replicationSaveBehavior$,
      $statisticsMergeMode$,
      $readingGoalsMergeMode$
    );

  async function onCloudBookClick(book: CloudBook) {
    if (selectMode) return;
    // Only a cached list so far: wait for the first refresh, so offline says Needs connection.
    if (fedoraReachable === null) await refreshFedora();
    if (cloudDownload) {
      showLibraryToast(`One book at a time: “${cloudDownload.title}” is still downloading.`);
      return;
    }
    if (fedoraReachable === false) {
      showLibraryToast(`“${book.title}” needs a connection. Connect to ${SERVER_NAME} to download it.`);
      return;
    }
    if (replicationToProgress) {
      showLibraryToast('Wait for the current import to finish.');
      return;
    }

    const { key } = book;
    cloudDownload = { key, title: book.title, fraction: 0 };
    interruptedKeys = cloneMutateSet(interruptedKeys, (set) => set.delete(key));
    const onFraction = (fraction: number) => {
      if (cloudDownload?.key === key) cloudDownload = { ...cloudDownload, fraction };
    };

    let id: number;
    try {
      if (book.source.kind === 'uploaded') {
        const parts = await downloadUploaded(book.source.entry, onFraction, libraryDownloadDeps);
        id = await saveUploadedBook(parts, book.title, browserSaveHandler());
      } else {
        const file = await downloadDropped(book.source.entry, onFraction, libraryDownloadDeps);
        id = await importDroppedBook(file);
      }
    } catch (error: any) {
      cloudDownload = null;
      if (error instanceof DownloadError) {
        interruptedKeys = cloneMutateSet(interruptedKeys, (set) => set.add(key));
      } else {
        showError('Download failed', error?.message ?? String(error), 'Error(s) occurred during download');
      }
      return;
    }

    onFraction(1);
    openBook(id);
    cloudDownload = null;
  }

  /** ttsu's normal import into this browser, then the same upload as the Upload button. */
  async function importDroppedBook(file: File) {
    const imported: { id: number; title: string }[] = [];
    const error = await importData(
      document,
      browserSaveHandler(),
      [file],
      new AbortController().signal,
      undefined,
      imported
    ).catch((catchedError) => catchedError.message);
    const [book] = imported;
    if (!book) throw new Error(error || `Couldn't import ${file.name}`);
    // A failed upload is queued and retried later; the book opens either way.
    await uploadOrQueue(book.title, fedoraUploadDeps).catch(() => undefined);
    refreshPendingUploads();
    return book.id;
  }

  let optionsBook: { id: number; title: string } | null = null;
  let optionsChecking = false;
  let optionsWarning = '';

  function openBookOptions(id: number) {
    const card = $bookCards$.find((c) => c.id === id);
    if (!card) return;
    optionsBook = { id, title: card.title };
    optionsChecking = false;
    optionsWarning = '';
  }

  /** Why removing this browser's copy would lose something; '' when Fedora has it all. */
  async function removalBlocker({ id, title }: { id: number; title: string }) {
    const listing = await refreshFedora();
    if (!listing) {
      return `Can’t reach ${SERVER_NAME} right now, so “${title}” can’t be confirmed there. Try again when you’re connected.`;
    }
    const [merged] = mergeLibrary([{ id, title }], listing);
    const remote = merged.state === 'local' ? merged.uploaded : null;
    if (!remote) {
      return `“${title}” is only on this device. Removing it would delete the only copy, so upload it first.`;
    }
    const bookmark = await (await database.db).get('bookmark', id);
    if ((bookmark?.lastBookmarkModified ?? 0) > remote.remoteBookmarkModified) {
      return `“${title}” has reading progress that hasn’t synced to ${SERVER_NAME} yet. Open it while connected, then try again.`;
    }
    return '';
  }

  async function removeFromDevice() {
    const book = optionsBook;
    if (!book || optionsChecking) return;
    if (replicationToProgress) {
      optionsWarning = 'Wait for the current import to finish, then try again.';
      return;
    }
    optionsChecking = true;
    try {
      const warning = await removalBlocker(book);
      if (optionsBook !== book) return;
      if (warning) {
        optionsWarning = warning;
        return;
      }
      // Always this browser's copy, whichever storage source is selected.
      const browserHandler = getStorageHandler(window, StorageKey.BROWSER, '');
      await browserHandler.getBookList();
      const { error } = await browserHandler.deleteBookData(
        [book.title],
        new AbortController().signal,
        $keepLocalStatisticsOnDeletion$
      );
      if (error) throw new Error(error);
      optionsBook = null;
      showLibraryToast(`Removed. “${book.title}” is still on ${SERVER_NAME}.`);
    } catch (error: any) {
      optionsBook = null;
      showError('Remove failed', error?.message ?? String(error), 'Error(s) occurred during removal');
    } finally {
      optionsChecking = false;
    }
  }

  function bookmarkToProgress(b: BooksDbBookmarkData | undefined) {
    return b?.progress
      ? {
          progress: typeof b.progress === 'string' ? +b.progress.slice(0, -1) : b.progress,
          lastBookmarkModified: b.lastBookmarkModified || 0
        }
      : { progress: 0, lastBookmarkModified: 0 };
  }

  function sortBookCards(
    card1: BookCardProps,
    card2: BookCardProps,
    sortProp: SortOption,
    isTitleSort: boolean
  ) {
    const card1Prop = card1[sortProp.property] || (isTitleSort ? '' : 0);
    const card2Prop = card2[sortProp.property] || (isTitleSort ? '' : 0);

    let sortDiff = 0;

    if (sortProp.direction === SortDirection.ASC) {
      sortDiff = isTitleSort
        ? card1.title.localeCompare(card2.title, 'ja-JP', { numeric: true })
        : +card1Prop - +card2Prop;
    } else {
      sortDiff = isTitleSort
        ? card2.title.localeCompare(card1.title, 'ja-JP', { numeric: true })
        : +card2Prop - +card1Prop;
    }

    if (!sortDiff) {
      sortDiff = card1.title.localeCompare(card2.title, 'ja-JP', { numeric: true });
    }

    return sortDiff;
  }

  async function onBookClick(bookId: number) {
    if (!operationAllowed()) {
      return;
    }

    if (!selectMode) {
      dialogManager.dialogs$.next([
        {
          component: '<div/>',
          disableCloseOnClick: true
        }
      ]);

      let idToOpen = bookId;

      try {
        const bookItem = $bookCards$.find((book) => book.id === bookId);

        if (!bookItem) {
          throw new Error('Book title not found');
        }

        const isForBrowser = $storageSource$ === StorageKey.BROWSER;
        const handler = getStorageHandler(
          window,
          $storageSource$,
          '',
          isForBrowser,
          $cacheStorageData$,
          $replicationSaveBehavior$,
          $statisticsMergeMode$,
          $readingGoalsMergeMode$
        );

        if (!cacheStorageData$) {
          handler.clearData(false);
        }

        handler.startContext({
          id: isForBrowser ? bookItem.id : 0,
          title: bookItem.title,
          imagePath: bookItem.imagePath
        });

        idToOpen = await handler.prepareBookForReading();

        if (!$hideExternalReadHint$ && handler instanceof ApiStorageHandler) {
          const nextAction = await new Promise<string>((resolver) => {
            dialogManager.dialogs$.next([
              {
                component: ExternalReadDialog,
                props: { resolver },
                disableCloseOnClick: true
              }
            ]);
          });

          if (nextAction === 'cancel') {
            return;
          }

          if (nextAction === 'export') {
            selectedBookIds = cloneMutateSet(selectedBookIds, (set) => {
              set.add(bookId);
            });
            selectMode = true;

            await tick();

            return onReplicateData();
          }
        }

        dialogManager.dialogs$.next([]);
      } catch (error: any) {
        const message = `Error opening book: ${error.message}`;

        logger.warn(message);

        dialogManager.dialogs$.next([
          {
            component: MessageDialog,
            props: {
              title: 'Error',
              message
            }
          }
        ]);

        return;
      }

      openBook(idToOpen);
      return;
    }

    selectedBookIds = cloneMutateSet(selectedBookIds, (set) => {
      if (set.has(bookId)) {
        set.delete(bookId);
        return;
      }
      set.add(bookId);
    });
  }

  function operationAllowed() {
    const connectivityPass = !(
      ($storageSource$ === StorageKey.GDRIVE || $storageSource$ === StorageKey.ONEDRIVE) &&
      !$isOnline$
    );

    if (!connectivityPass && !replicationToProgress) {
      const message = 'You have to be online for this operation';

      logger.warn(message);

      dialogManager.dialogs$.next([
        {
          component: MessageDialog,
          props: {
            title: 'Failure',
            message
          }
        }
      ]);
    }

    return !replicationToProgress && connectivityPass;
  }

  function openBook(bookId: number) {
    if (!bookId) {
      return;
    }

    database.putLastItem(bookId);
    gotoBook(bookId);
  }

  async function gotoBook(id: number) {
    await goto(`${pagePath}/b?id=${id}`);
  }

  async function onFilesChange(fileList: FileList | File[], uploadToFedora = false) {
    // Upload imports into this browser and queues on failure, so it needs no connectivity gate.
    if (uploadToFedora ? replicationToProgress : !operationAllowed()) {
      return;
    }

    cancelTooltip = `Cancels the current Import\nAlready imported data will not be deleted`;

    initializeReplicationProgressData();

    const supportedExtRegex = /\.(?:htmlz|epub|txt)$/;
    const files = Array.from(fileList).filter((f) => supportedExtRegex.test(f.name));
    const errorTitle = 'Bookimport failed';

    if (!files.length) {
      resetProgress();

      showError(errorTitle, 'File(s) must be HTMLZ, TXT or EPUB', '');
      return;
    }

    const imported: { id: number; title: string }[] = [];
    const importTarget = uploadToFedora ? StorageKey.BROWSER : $storageSource$;
    const error = await importData(
      document,
      getStorageHandler(
        window,
        importTarget,
        '',
        importTarget === StorageKey.BROWSER,
        $cacheStorageData$,
        $replicationSaveBehavior$,
        $statisticsMergeMode$,
        $readingGoalsMergeMode$
      ),
      files,
      cancelSignal,
      uploadToFedora ? undefined : $fileCountData$,
      imported
    ).catch((catchedError) => catchedError.message);

    if (uploadToFedora && imported.length) {
      // Cancel aborts the in-flight upload and queues the rest (retried by the next flush).
      const signal = cancelSignal;
      const deps: UploadDeps = {
        ...fedoraUploadDeps,
        replicateToFedora: (ctx) => replicateToFedora(ctx, signal)
      };
      for (const book of imported) {
        if (signal.aborted) await addPendingUpload(book.title);
        else await uploadOrQueue(book.title, deps);
      }
      refreshPendingUploads();
      refreshFedora();
    }

    resetProgress();

    if (error) {
      showError(errorTitle, error, 'Error(s) occurred during bookimport');
    }
  }

  function showError(title: string, message: string, fallbackMessage: string) {
    const showReport = logger.errorCount > 1;

    logger.warn(message);

    dialogManager.dialogs$.next([
      {
        component: showReport ? LogReportDialog : MessageDialog,
        props: {
          title,
          message: showReport ? fallbackMessage : message
        }
      }
    ]);
  }

  function initializeReplicationProgressData() {
    replicationDone = new Subject<void>();
    replicationProgress$.pipe(takeUntil(replicationDone)).subscribe(updateProgress);
    replicationProgressRemaining = '~ ??:??:??';
    replicationProgress = 0;
    replicationToProgress = 1;
    executionStart = Date.now();

    logger.clearHistory();

    cancelToken = new AbortController();
    cancelSignal = cancelToken.signal;
  }

  function resetProgress() {
    replicationDone.next();
    replicationDone.complete();
    replicationToProgress = 0;
    replicationProgress = 0;
    cancelTooltip = '';
  }

  function onSelectAllBooks() {
    const bookCards = $bookCards$;
    selectedBookIds = cloneMutateSet(selectedBookIds, (set) => {
      bookCards.forEach((x) => set.add(x.id));
    });
  }

  function backToCurrentBook() {
    const currentBookId = $currentBookId$;
    if (!currentBookId) return;
    gotoBook(currentBookId);
  }

  async function removeBooks(bookIds: number[]) {
    if (!operationAllowed()) {
      return;
    }

    cancelTooltip = `Cancels the Deletion\nAlready deleted data will not be restored`;

    initializeReplicationProgressData();

    const currentBookCount = $bookCards$.length;
    const handler = getStorageHandler(window, $storageSource$, '');
    const { error, deleted } = await handler.deleteBookData(
      $bookCards$.reduce((toDelete, card) => {
        if (bookIds.includes(card.id)) {
          toDelete.push(card.title);
        }
        return toDelete;
      }, [] as string[]),
      cancelSignal,
      $keepLocalStatisticsOnDeletion$
    );

    resetProgress();

    await tick();

    if (deleted.length === currentBookCount) {
      selectMode = false;
    } else {
      selectedBookIds = cloneMutateSet(selectedBookIds, (set) => {
        deleted.forEach((deletedBookId) => set.delete(deletedBookId));
      });
    }

    if (error) {
      showError('Deletion failed', error, 'Error(s) occurred during deletion');
    }
  }

  async function onImportBackup(file: File) {
    if (!operationAllowed()) {
      return;
    }

    const errorTitle = 'Import failed';

    cancelTooltip = `Cancels the current Import\nAlready imported data will not be deleted`;

    initializeReplicationProgressData();

    if (!file.name.endsWith('.zip')) {
      resetProgress();

      showError(errorTitle, 'Invalid file - expected zip archive', '');
      return;
    }

    const error = await importBackup(
      getStorageHandler(
        window,
        StorageKey.BACKUP,
        undefined,
        $storageSource$ === StorageKey.BROWSER,
        $cacheStorageData$,
        $replicationSaveBehavior$,
        $statisticsMergeMode$,
        $readingGoalsMergeMode$
      ),
      getStorageHandler(
        window,
        $storageSource$,
        '',
        $storageSource$ === StorageKey.BROWSER,
        $cacheStorageData$,
        $replicationSaveBehavior$,
        $statisticsMergeMode$,
        $readingGoalsMergeMode$
      ),
      file,
      cancelSignal
    ).catch((err) => err.message);

    resetProgress();

    if (error) {
      showError(errorTitle, error, 'Error(s) occurred during import');
    }
  }

  function onDomainHintClick() {
    dialogManager.dialogs$.next([
      {
        component: MessageDialog,
        props: {
          title: 'Old Domain',
          message:
            'You are currently using the old domain of ッツ Reader - consider switching to https://reader.ttsu.app to prevent issues and to ensure full features'
        },
        disableCloseOnClick: true
      }
    ]);
  }

  function onBugReportClick() {
    dialogManager.dialogs$.next([
      {
        component: LogReportDialog,
        props: {
          title: 'Bug Report',
          message: 'Please include the attached file for your report'
        }
      }
    ]);
  }

  function onReplicateData() {
    dialogManager.dialogs$.next([{ component: BookExportDialog, disableCloseOnClick: true }]);
  }

  async function onDeleteStatistics() {
    const titles = $bookCards$
      .filter((card) => selectedBookIds.has(card.id))
      .map((book) => book.title);

    let wasCanceled = false;

    if ($confirmStatisticsDeletion$) {
      wasCanceled = await new Promise((resolver) => {
        dialogManager.dialogs$.next([
          {
            component: ConfirmDialog,
            props: {
              dialogHeader: 'Delete Data',
              dialogMessage: `This will delete all Statistics for the selected ${pluralize(
                titles.length,
                'Title',
                false
              )} (which may include start and/or completion Data)\n\nExecute a one time Sync with an export behavior of "replace" and/or statistics merge mode of "replace" to apply deletions to other devices`,
              contentStyles: 'white-space: pre-line;',
              resolver
            }
          }
        ]);
      });
    }

    if (wasCanceled) {
      return;
    }

    cancelTooltip = `Cancels the current Process`;

    initializeReplicationProgressData();

    const limiter = pLimit(1);
    const tasks: Promise<void>[] = [];

    let failed = 0;

    replicationProgress$.next({ progressBase: 1, maxProgress: titles.length });

    titles.forEach((title) => {
      tasks.push(
        limiter(async () => {
          try {
            throwIfAborted(cancelSignal);
            await database.deleteStatisticEntries([title], true);

            replicationProgress$.next({ progressToAdd: 1 });
          } catch (error) {
            handleErrorDuringReplication(error, `Error on deleting statistics for ${title}: `, [
              limiter
            ]);

            failed += 1;
          }
        })
      );
    });

    await Promise.all(tasks).catch(() => {});

    resetProgress();

    if (failed) {
      const errorMessage = `Unable to delete statistics of ${pluralize(failed, 'Title')}`;

      showError('Deletion Failed', errorMessage, errorMessage);
    }
  }

  function updateProgress(replicationProgressData: ReplicationProgress) {
    if (cancelSignal.aborted) {
      return;
    }

    progressBase = replicationProgressData.progressBase || progressBase || 0;
    replicationToProgress = replicationProgressData.maxProgress || replicationToProgress || 0;

    if (replicationProgressData.skipStep) {
      const progressDiffToAdd =
        Math.ceil(replicationProgress / progressBase) * progressBase - replicationProgress;

      replicationProgress =
        Math.floor(
          (replicationProgress + (progressDiffToAdd || progressBase) + Number.EPSILON) * 1000
        ) / 1000;
    } else if (replicationProgressData.completeStep) {
      const progressDiffToAdd = Math.ceil(replicationProgress) - replicationProgress;

      replicationProgress =
        Math.floor((replicationProgress + progressDiffToAdd + Number.EPSILON) * 1000) / 1000;
    } else if (replicationProgressData.progressToAdd && replicationProgressData.progressToAdd > 0) {
      replicationProgress =
        Math.floor(
          (replicationProgress + replicationProgressData.progressToAdd + Number.EPSILON) * 1000
        ) / 1000;
    }

    if (replicationProgressData.progressToAdd) {
      const duration = (Date.now() - executionStart) / 1000;
      const processPerSecond = replicationProgress / duration;
      const remainingTime = (replicationToProgress - replicationProgress) / processPerSecond;

      replicationProgressRemaining =
        replicationToProgress > replicationProgress
          ? `~ ${getTimestamp(Math.ceil(remainingTime))}`
          : '~ 00:00:01';
    }
  }

  const replicator$ = executeReplicate$.pipe(
    switchMap(async () => {
      if (!operationAllowed()) {
        return;
      }

      cancelTooltip = 'Cancels the current export';

      initializeReplicationProgressData();

      const handlers = [$storageSource$, $lastExportedTarget$].map((storageType) =>
        getStorageHandler(
          window,
          storageType,
          '',
          $lastExportedTarget$ === StorageKey.BROWSER,
          $cacheStorageData$,
          $replicationSaveBehavior$,
          $statisticsMergeMode$,
          $readingGoalsMergeMode$
        )
      );
      const books = $bookCards$.filter((card) => selectedBookIds.has(card.id));
      const error = await replicateData(
        handlers[0],
        handlers[1],
        false,
        books.map((book) => ({ title: book.title, imagePath: book.imagePath })),
        $lastExportedTypes$,
        cancelSignal
      ).catch((err) => err.message);

      resetProgress();

      if (error) {
        showError('Export failed', error, 'Error(s) occurred during export');
      }
    }),
    reduceToEmptyString()
  );

  function getTimestamp(seconds: number) {
    return seconds && Number.isFinite(seconds)
      ? new Date(seconds * 1000).toISOString().substr(11, 8)
      : '??:??:??';
  }
</script>

<svelte:head>
  <title>{formatPageTitle('Book Manager')}</title>
</svelte:head>

{$replicator$ ?? ''}

<div class="elevation-4 fixed inset-x-0 top-0 z-10">
  <BookManagerHeader
    hasBookOpened={!!$currentBookId$}
    booksTab={managerTab === 'books'}
    selectedCount={selectedBookIds.size}
    hasBooks={!!$bookCards$?.length}
    {cancelTooltip}
    {replicationProgress}
    {replicationToProgress}
    {replicationProgressRemaining}
    bind:selectMode
    on:selectAllClick={onSelectAllBooks}
    on:backToBookClick={backToCurrentBook}
    on:removeClick={() => removeBooks(Array.from(selectedBookIds))}
    on:filesChange={(ev) => onFilesChange(ev.detail)}
    on:domainHintClick={onDomainHintClick}
    on:bugReportClick={onBugReportClick}
    on:cancelReplication={() => {
      if (!cancelSignal.aborted) {
        cancelToken.abort();
        replicationProgressRemaining = 'Canceling ...';
      }
    }}
    on:selectionToStatistics={() => {
      $preFilteredTitlesForStatistics$ = new Set(
        $bookCards$.filter((card) => selectedBookIds.has(card.id)).map((book) => book.title)
      );

      goto(`${pagePath}${mergeEntries.STATISTICS.routeId}`);
    }}
    on:deleteStatistics={onDeleteStatistics}
    on:replicateData={onReplicateData}
    on:importBackup={(ev) => onImportBackup(ev.detail)}
  />
  <div class="flex h-10 bg-gray-700 text-white xl:h-9" role="tablist">
    <div class="flex w-full {pxScreen}">
      <button
        role="tab"
        aria-selected={managerTab === 'books'}
        class="flex-1 border-b-2 text-sm font-medium transition-opacity"
        class:border-white={managerTab === 'books'}
        class:border-transparent={managerTab !== 'books'}
        class:opacity-60={managerTab !== 'books'}
        on:click={() => (managerTab = 'books')}>Books</button
      >
      <button
        role="tab"
        aria-selected={managerTab === 'dictionaries'}
        class="flex-1 border-b-2 text-sm font-medium transition-opacity"
        class:border-white={managerTab === 'dictionaries'}
        class:border-transparent={managerTab !== 'dictionaries'}
        class:opacity-60={managerTab !== 'dictionaries'}
        on:click={() => (managerTab = 'dictionaries')}>Dictionaries</button
      >
    </div>
  </div>
</div>

<div
  tabindex="0"
  role="button"
  class="{pxScreen} h-full pt-[6.5rem] xl:pt-[5.75rem]"
  on:dragenter={(ev) => ev.preventDefault()}
  on:dragover={(ev) => ev.preventDefault()}
  on:dragend={(ev) => ev.preventDefault()}
  on:drop={(ev) => ev.preventDefault()}
  on:drop={(ev) => managerTab === 'books' && getDropEventFiles(ev).then(onFilesChange)}
>
  {#if managerTab === 'books'}
    <div class="relative z-[1] flex items-center justify-between gap-3 py-2" data-testid="books-subrow">
      <span class="min-w-0 truncate text-sm opacity-70">
        {fedoraBookCount === null ? '' : `${pluralize(fedoraBookCount, 'book')} on ${SERVER_NAME} · `}{browserBookCount} on this device
      </span>
      <label class="{buttonClasses} shrink-0 border border-current">
        Upload
        <input
          type="file"
          accept="application/epub+zip,.epub,.htmlz,plain/text,.txt"
          multiple
          hidden
          use:inputFile={(files) => onFilesChange(files, true)}
        />
      </label>
    </div>
    {#if isBrowserSource && fedoraReachable === false}
      <div
        class="relative z-[1] mb-3 flex items-center justify-between gap-3 rounded border border-yellow-300 bg-yellow-50 px-3 py-2 text-sm text-yellow-900"
        role="status"
        data-testid="fedora-offline"
      >
        <span>
          {fedoraListing
            ? `Offline. Showing ${SERVER_NAME}’s library from the last time you were connected.`
            : `Offline. Can’t reach ${SERVER_NAME} to show its library.`}
        </span>
        <button
          type="button"
          class="shrink-0 rounded border border-current px-3 py-1 font-medium"
          on:click={reconnectFedora}>Retry</button
        >
      </div>
    {/if}
  {/if}
  {#if managerTab === 'dictionaries'}
    <DictionaryTab transfers={dictionaryTransfers} savedVersion={$dictionariesSavedVersion} />
  {:else if !$bookCards$ || $booksAreLoading$ || (isBrowserSource && !$bookCards$.length && !fedoraListSettled)}
    <div data-testid="books-loading">Loading...</div>
  {:else if $bookCards$.length || cloudBooks.length}
    <BookCardList
      currentBookId={$currentBookId$}
      {selectedBookIds}
      bookCards={$bookCards$}
      showOptions={isBrowserSource}
      pendingTitles={pendingUploadTitles}
      on:bookClick={(ev) => onBookClick(ev.detail.id)}
      on:removeBookClick={(ev) => removeBooks([ev.detail.id])}
      on:optionsClick={(ev) => openBookOptions(ev.detail.id)}
    >
      {#each cloudBooks as book (book.key)}
        <CloudCard
          {book}
          state={cloudDownload?.key === book.key
            ? 'downloading'
            : fedoraReachable === false
              ? 'needs-connection'
              : 'fedora'}
          fraction={cloudDownload?.key === book.key ? cloudDownload.fraction : 0}
          interrupted={interruptedKeys.has(book.key)}
          reachable={fedoraReachable === true}
          dimmed={selectMode}
          on:click={() => onCloudBookClick(book)}
        />
      {/each}
    </BookCardList>
  {:else}
    <div class="flex justify-center pt-44 text-gray-400 text-opacity-40">
      <div class="flex w-3/6 justify-center xl:w-3/12">
        <Fa icon={faUpload} style="width: 100%; height: auto" />
      </div>
    </div>
    <label class="fixed inset-0 z-0">
      <input
        type="file"
        accept="application/epub+zip,.epub,.htmlz,plain/text,.txt"
        multiple
        hidden
        use:inputFile={onFilesChange}
      />
    </label>
  {/if}
</div>

{#if optionsBook}
  <BookOptions
    title={optionsBook.title}
    checking={optionsChecking}
    warning={optionsWarning}
    on:remove={removeFromDevice}
    on:close={() => (optionsBook = null)}
  />
{/if}
{#if libraryToast}
  <div
    class="fixed inset-x-4 bottom-4 z-40 rounded-md bg-gray-800 px-3 py-2.5 text-sm text-white shadow-lg"
    role="status"
    data-testid="library-toast"
  >
    {libraryToast}
  </div>
{/if}
