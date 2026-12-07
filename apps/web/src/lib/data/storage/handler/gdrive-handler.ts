/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 *
 * ttsu-host: replaces the Google Drive backend with the self-hosted ttsu-host
 * file store served from the same origin under /api/. The class keeps its
 * GDrive name so the existing "GDrive" UI wiring (default source, sync target,
 * export dialogs) works unchanged.
 *
 * Layout on the server mirrors the Drive layout: one folder per (sanitized) book
 * title holding bookdata_/progress_/statistics_/cover_/... files, plus root files
 * (reading goals). A file id is "<folderId>|<slot>" where slot is the filename up
 * to its first "_", so ids stay stable across the renames ttsu does on every save.
 */

import type { BookCardProps } from '$lib/components/book-card/book-card-props';
import type {
  BooksDbBookData,
  BooksDbBookmarkData,
  BooksDbStatistic
} from '$lib/data/database/books-db/versions/books-db';
import { MergeMode } from '$lib/data/merge-mode';
import { ApiStorageHandler } from '$lib/data/storage/handler/api-handler';
import { BaseStorageHandler, type ExternalFile } from '$lib/data/storage/handler/base-handler';
import { StorageKey } from '$lib/data/storage/storage-types';
import { database, gDriveStorageSource$ } from '$lib/data/store';
import { ReplicationSaveBehavior } from '$lib/functions/replication/replication-options';
import { mergeStatistics, updateStatisticToStore } from '$lib/functions/statistic-util';

const ROOT_ID = ':root:';
const API = '/api';

interface ListResponse {
  titles: { name: string; files: string[] }[];
  root: string[];
}

function slotOf(name: string) {
  return name.split('_')[0];
}

function folderParam(folderId: string) {
  return folderId === ROOT_ID ? '' : folderId;
}

export class GDriveStorageHandler extends ApiStorageHandler {
  constructor(window: Window) {
    super(StorageKey.GDRIVE, window, '');
  }

  setInternalSettings(storageSourceName: string) {
    const newStorageSource = storageSourceName || gDriveStorageSource$.getValue();

    if (newStorageSource !== this.storageSourceName) {
      this.clearData();
    }

    this.storageSourceName = newStorageSource;
  }

  async getBookList() {
    if (!this.dataListFetched) {
      database.listLoading$.next(true);

      try {
        await this.ensureTitle();

        const list: ListResponse = await this.api('GET', 'list');

        for (let index = 0, { length } = list.titles; index < length; index += 1) {
          const { name, files } = list.titles[index];
          const title = BaseStorageHandler.desanitizeFilename(name);

          this.titleToId.set(title, name);
          this.setTitleData(
            title,
            files.map((fileName) => ServerFile(name, fileName))
          );
        }

        for (let index = 0, { length } = list.root; index < length; index += 1) {
          this.setRootFile(list.root[index], ServerFile(ROOT_ID, list.root[index]));
        }

        this.rootFileListFetched = true;
        this.dataListFetched = true;
      } catch (error) {
        this.clearData();
        throw error;
      }
    }

    return [...this.titleToBookCard.values()];
  }

  protected async ensureTitle(name = BaseStorageHandler.rootName, _parent = '', readOnly = false) {
    if (name === BaseStorageHandler.rootName) {
      this.rootId = ROOT_ID;

      return this.rootId;
    }

    const externalId = this.titleToId.get(name);

    if (externalId) {
      return externalId;
    }

    const sanitizedName = BaseStorageHandler.sanitizeForFilename(name);
    const { exists }: { exists: boolean } = await this.api('GET', 'folder', {
      title: sanitizedName
    });

    if (!exists) {
      if (readOnly) {
        return '';
      }

      await this.api('POST', 'folder', { title: sanitizedName });
    }

    this.titleToId.set(name, sanitizedName);

    return sanitizedName;
  }

  // ttsu-host: the handler is a shared singleton, and opening another book switches currentContext
  // while a request is still in flight. Upstream ApiStorageHandler reads currentContext.title after
  // its network awaits, so a late answer for book A would be filed under book B: B's cached file
  // list (then B reads A's progress_) and B's book card. The overrides below are upstream's code
  // with the title read before the first await, and file lists are cached under the book that owns
  // the folder (titleOwning), never under whatever book is current when the answer arrives.
  async updateLastRead(book: BooksDbBookData) {
    const { title } = this.currentContext;
    const { titleId, files, file } = await this.getExternalFile('bookdata_');

    if (!file) {
      return;
    }

    const filename = BaseStorageHandler.getBookFileName(book);
    const { characters, lastBookModified, lastBookOpen } =
      BaseStorageHandler.getBookMetadata(filename);

    await this.upload(titleId, filename, files, file, undefined);

    this.addBookCard(title, { characters, lastBookModified, lastBookOpen });
  }

  async saveBook(data: Omit<BooksDbBookData, 'id'> | File, skipTimestampFallback = true) {
    const { title } = this.currentContext;
    const { titleId, files, file } = await this.getExternalFile('bookdata_', '', 0.2, false);
    const filename = BaseStorageHandler.getBookFileName(
      data,
      skipTimestampFallback ? '' : file?.name
    );
    const { characters, lastBookModified, lastBookOpen } =
      BaseStorageHandler.getBookMetadata(filename);

    if (file && this.saveBehavior === ReplicationSaveBehavior.NewOnly) {
      const { lastBookModified: existingBookModified, lastBookOpen: existingBookOpen } =
        BaseStorageHandler.getBookMetadata(file.name);

      if (
        existingBookModified &&
        lastBookModified &&
        existingBookModified >= lastBookModified &&
        (existingBookOpen || 0) >= (lastBookOpen || 0)
      ) {
        return 0;
      }
    }

    if (data instanceof File) {
      await this.upload(titleId, filename, files, file, data);
    } else {
      await this.upload(titleId, filename, files, file, await this.zipBookData(data, 0.2), '', 0.6);
    }

    this.addBookCard(title, { characters, lastBookModified, lastBookOpen });

    return 0;
  }

  async saveProgress(data: File | BooksDbBookmarkData) {
    const { title } = this.currentContext;
    const filename = BaseStorageHandler.getProgressFileName(data);
    const progressData = data instanceof File ? data : JSON.stringify(data);
    const { titleId, files, file } = await this.getExternalFile('progress_', '', 0.2, false);
    const { lastBookmarkModified, progress } = BaseStorageHandler.getProgressMetadata(filename);

    await this.upload(titleId, filename, files, file, progressData);

    this.addBookCard(title, { lastBookmarkModified, progress });
  }

  async saveStatistics(statistics: BooksDbStatistic[], lastStatisticModified: number) {
    const { title } = this.currentContext;
    const isMerge = this.statisticsMergeMode === MergeMode.MERGE;
    const {
      titleId,
      files,
      file,
      data: existingData
    } = await this.getExternalFile('statistics_', isMerge ? 'json' : '', 0.2, false);

    let statisticsToStore: BooksDbStatistic[] = statistics;
    let newStatisticModified = lastStatisticModified;

    if (isMerge) {
      statisticsToStore = mergeStatistics(
        statistics,
        existingData,
        this.saveBehavior === ReplicationSaveBehavior.NewOnly
      );
    }

    ({ statisticsToStore, newStatisticModified } = updateStatisticToStore(
      statisticsToStore,
      newStatisticModified
    ));

    const filename = BaseStorageHandler.getStatisticsFileName(
      statisticsToStore,
      newStatisticModified
    );

    await this.upload(titleId, filename, files, file, JSON.stringify(statisticsToStore));

    this.addBookCard(title, {});
  }

  async saveCover(data: Blob | undefined) {
    if (!data) {
      BaseStorageHandler.reportProgress();
      return;
    }

    const { title } = this.currentContext;
    const { titleId, files, file } = await this.getExternalFile('cover_', '', 0.2, false);

    if (!file?.id) {
      const filename = await BaseStorageHandler.getCoverFileName(data);

      await this.upload(titleId, filename, files, undefined, data);
    }

    if (this.titleToBookCard.has(title)) {
      this.addBookCard(title, { imagePath: data });
    }
  }

  protected async getExternalFiles(remoteTitleId: string) {
    const title = this.titleOwning(remoteTitleId);

    if ((!this.cacheStorageData || !this.dataListFetched) && !this.titleToFiles.has(title)) {
      const { files }: { files: string[] } = await this.api('GET', 'folder', {
        title: remoteTitleId
      });

      if (files.length) {
        this.setTitleData(
          title,
          files.map((fileName) => ServerFile(remoteTitleId, fileName))
        );
      }
    }

    return this.titleToFiles.get(title) || [];
  }

  protected updateAfterUpload(
    id: string,
    name: string,
    files: ExternalFile[],
    remoteFile: ExternalFile | undefined,
    extraData = {},
    rootFilePrefix?: string
  ) {
    if (rootFilePrefix) {
      super.updateAfterUpload(id, name, files, remoteFile, extraData, rootFilePrefix);
      return;
    }

    const title = this.titleOwning(splitId(id)[0]);

    if (remoteFile) {
      const titleFiles = files.map((file) => {
        const updatedFile = file;
        if (file.name === remoteFile.name) {
          updatedFile.name = name;
        }

        return updatedFile;
      });

      this.titleToFiles.set(title, titleFiles);
    } else {
      files.push({ id, name, ...extraData });

      this.titleToFiles.set(title, files);
    }
  }

  /** The current book's title if `remoteTitleId` is its folder, else the title mapped to it. */
  private titleOwning(remoteTitleId: string) {
    const { title } = this.currentContext;

    if (this.titleToId.get(title) === remoteTitleId) {
      return title;
    }

    for (const [candidate, id] of this.titleToId) {
      if (id === remoteTitleId) {
        return candidate;
      }
    }

    return title;
  }

  protected async setRootFiles() {
    if ((!this.cacheStorageData || !this.rootFileListFetched) && !this.rootFiles.size) {
      const { files }: { files: string[] } = await this.api('GET', 'folder', { title: '' });

      for (let index = 0, { length } = files; index < length; index += 1) {
        this.setRootFile(files[index], ServerFile(ROOT_ID, files[index]));
      }

      this.rootFileListFetched = true;
    }
  }

  protected retrieve(
    file: ExternalFile,
    typeToRetrieve: XMLHttpRequestResponseType,
    progressBase = 1
  ) {
    const [folderId, slot] = splitId(file.id);

    return this.request(
      apiUrl('file', { title: folderParam(folderId), slot }),
      { trackDownload: true, skipAuth: true },
      typeToRetrieve,
      progressBase
    );
  }

  protected async upload(
    folderId: string,
    name: string,
    files: ExternalFile[],
    externalFile: ExternalFile | undefined,
    data: Blob | string | undefined,
    rootFilePrefix?: string,
    progressBase = 0.8
  ): Promise<ExternalFile> {
    const params: Record<string, string> = { title: folderParam(folderId), name };

    if (data === undefined) {
      params.rename = '1';
    }

    const response: { name: string } = await this.request(
      apiUrl('file', params),
      {
        method: 'PUT',
        body: data === undefined ? null : data,
        trackUpload: true,
        skipAuth: true
      },
      'json',
      progressBase
    );
    const id = `${folderId}|${slotOf(response.name)}`;

    this.updateAfterUpload(id, response.name, files, externalFile, {}, rootFilePrefix);

    return { id, name: response.name };
  }

  protected async executeDelete(id: string) {
    await this.api('DELETE', 'folder', { title: id });
  }

  private api(method: string, path: string, params: Record<string, string> = {}) {
    return this.request(apiUrl(path, params), { method, skipAuth: true }, 'json');
  }

  private setTitleData(title: string, files: ExternalFile[]) {
    if (!files.length) {
      return;
    }

    const bookCard: BookCardProps = {
      id: BaseStorageHandler.getDummyId(),
      title,
      imagePath: '',
      characters: 0,
      lastBookModified: 0,
      lastBookOpen: 0,
      progress: 0,
      lastBookmarkModified: 0,
      isPlaceholder: false
    };

    for (let index = 0, { length } = files; index < length; index += 1) {
      const file = files[index];

      if (file.name.startsWith('bookdata_')) {
        const { characters, lastBookModified, lastBookOpen } = BaseStorageHandler.getBookMetadata(
          file.name
        );

        bookCard.characters = characters;
        bookCard.lastBookModified = lastBookModified;
        bookCard.lastBookOpen = lastBookOpen;
      } else if (file.name.startsWith('progress_')) {
        const { progress, lastBookmarkModified } = BaseStorageHandler.getProgressMetadata(
          file.name
        );

        bookCard.progress = progress;
        bookCard.lastBookmarkModified = lastBookmarkModified;
      } else if (file.name.startsWith('cover_')) {
        const [folderId] = splitId(file.id);

        bookCard.imagePath = apiUrl('file', { title: folderId, slot: 'cover' });
      }
    }

    this.titleToFiles.set(title, files);
    this.titleToBookCard.set(title, bookCard);
  }
}

// eslint-disable-next-line @typescript-eslint/naming-convention
function ServerFile(folderId: string, name: string): ExternalFile {
  return { id: `${folderId}|${slotOf(name)}`, name };
}

function splitId(id: string): [string, string] {
  const index = id.lastIndexOf('|');

  return [id.slice(0, index), id.slice(index + 1)];
}

function apiUrl(path: string, params: Record<string, string>) {
  return `${API}/${path}?${new URLSearchParams(params).toString()}`;
}
