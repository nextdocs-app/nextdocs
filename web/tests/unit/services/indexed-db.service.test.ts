import 'fake-indexeddb/auto';
import { indexedDBService } from '@/services/indexed-db.service';
import type { StoredDocument } from '@/types/document.types';

describe('indexed-db.service', () => {
  beforeEach(async () => {
    await indexedDBService.clearAllDocuments();
  });

  describe('saveDocument and getDocument', () => {
    it('should save and retrieve a document', async () => {
      const doc: StoredDocument = {
        id: 'test-doc',
        meta: {
          title: 'Test Document',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        yjsState: new Uint8Array([1, 2, 3, 4]),
        version: 1,
      };

      await indexedDBService.saveDocument(doc);
      const retrieved = await indexedDBService.getDocument('test-doc');

      expect(retrieved).toEqual(doc);
    });

    it('should return undefined for non-existent document', async () => {
      const retrieved = await indexedDBService.getDocument('non-existent');
      expect(retrieved).toBeUndefined();
    });

    it('should update existing document', async () => {
      const doc: StoredDocument = {
        id: 'test-doc',
        meta: {
          title: 'Original Title',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        yjsState: new Uint8Array([1, 2, 3]),
        version: 1,
      };

      await indexedDBService.saveDocument(doc);

      const updatedDoc: StoredDocument = {
        ...doc,
        meta: {
          ...doc.meta,
          title: 'Updated Title',
        },
      };

      await indexedDBService.saveDocument(updatedDoc);
      const retrieved = await indexedDBService.getDocument('test-doc');

      expect(retrieved?.meta.title).toBe('Updated Title');
    });
  });

  describe('updateDocumentMetadata', () => {
    it('should update only requested metadata fields and preserve stored state', async () => {
      const yjsState = new Uint8Array([9, 8, 7, 6]);
      const createdAt = '2024-01-01T00:00:00.000Z';
      const updatedAt = '2024-01-02T00:00:00.000Z';
      const doc: StoredDocument = {
        id: 'test-doc',
        meta: {
          title: 'Original Title',
          icon: { type: 'emoji', value: '📄' },
          cover: { type: 'upload', value: 'attachment-1', position: 0.5 },
          pageWidth: 'DEFAULT',
          createdAt,
          updatedAt,
          deletedAt: '2024-01-03T00:00:00.000Z',
          purgeAt: '2024-02-03T00:00:00.000Z',
        },
        yjsState,
        version: 3,
        origin: 'public-link',
      };

      await indexedDBService.saveDocument(doc);
      await indexedDBService.updateDocumentMetadata('test-doc', {
        title: 'Updated Title',
        pageWidth: 'WIDE',
      });

      const retrieved = await indexedDBService.getDocument('test-doc');
      expect(retrieved).toBeDefined();
      expect(retrieved?.id).toBe('test-doc');
      expect(retrieved?.yjsState).toEqual(yjsState);
      expect(retrieved?.version).toBe(3);
      expect(retrieved?.origin).toBe('public-link');
      expect(retrieved?.meta).toEqual({
        ...doc.meta,
        title: 'Updated Title',
        pageWidth: 'WIDE',
        updatedAt: expect.any(String),
      });
      expect(retrieved?.meta.title).toBe('Updated Title');
      expect(retrieved?.meta.pageWidth).toBe('WIDE');
      expect(retrieved?.meta.icon).toEqual(doc.meta.icon);
      expect(retrieved?.meta.cover).toEqual(doc.meta.cover);
      expect(retrieved?.meta.createdAt).toBe(createdAt);
      expect(retrieved?.meta.updatedAt).not.toBe(updatedAt);
      expect(Number.isNaN(Date.parse(retrieved?.meta.updatedAt ?? ''))).toBe(false);
    });

    it('should clear metadata fields explicitly set to undefined', async () => {
      const doc: StoredDocument = {
        id: 'test-doc',
        meta: {
          title: 'Title',
          icon: { type: 'emoji', value: '📄' },
          cover: { type: 'upload', value: 'attachment-1', position: 0.5 },
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: '2024-01-01T00:00:00.000Z',
          deletedAt: '2024-01-02T00:00:00.000Z',
          purgeAt: '2024-02-02T00:00:00.000Z',
        },
        yjsState: new Uint8Array([1, 2, 3]),
        version: 1,
      };

      await indexedDBService.saveDocument(doc);
      await indexedDBService.updateDocumentMetadata('test-doc', {
        icon: undefined,
        cover: undefined,
        deletedAt: undefined,
        purgeAt: undefined,
      });

      const retrieved = await indexedDBService.getDocument('test-doc');
      expect(retrieved?.meta.title).toBe('Title');
      expect(retrieved?.meta).not.toHaveProperty('icon');
      expect(retrieved?.meta).not.toHaveProperty('cover');
      expect(retrieved?.meta).not.toHaveProperty('deletedAt');
      expect(retrieved?.meta).not.toHaveProperty('purgeAt');
    });

    it('should reject for a non-existent document', async () => {
      await expect(
        indexedDBService.updateDocumentMetadata('missing-doc', { title: 'Nope' })
      ).rejects.toThrow('Document not found');
      expect(await indexedDBService.getDocument('missing-doc')).toBeUndefined();
    });

    it('should apply concurrent field-scoped updates without clobbering each other', async () => {
      const doc: StoredDocument = {
        id: 'test-doc',
        meta: {
          title: 'Original Title',
          pageWidth: 'DEFAULT',
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: '2024-01-01T00:00:00.000Z',
        },
        yjsState: new Uint8Array([4, 5, 6]),
        version: 2,
      };

      await indexedDBService.saveDocument(doc);
      await Promise.all([
        indexedDBService.updateDocumentMetadata('test-doc', { title: 'New Title' }),
        indexedDBService.updateDocumentMetadata('test-doc', {
          pageWidth: 'FULL',
          icon: { type: 'emoji', value: '🚀' },
        }),
      ]);

      const retrieved = await indexedDBService.getDocument('test-doc');
      expect(retrieved?.meta.title).toBe('New Title');
      expect(retrieved?.meta.pageWidth).toBe('FULL');
      expect(retrieved?.meta.icon).toEqual({ type: 'emoji', value: '🚀' });
      expect(retrieved?.yjsState).toEqual(doc.yjsState);
      expect(retrieved?.version).toBe(2);
    });
  });

  describe('deleteDocument', () => {
    it('should delete a document', async () => {
      const doc: StoredDocument = {
        id: 'test-doc',
        meta: {
          title: 'Test',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        yjsState: new Uint8Array([1, 2, 3]),
        version: 1,
      };

      await indexedDBService.saveDocument(doc);
      await indexedDBService.deleteDocument('test-doc');

      const retrieved = await indexedDBService.getDocument('test-doc');
      expect(retrieved).toBeUndefined();
    });
  });

  describe('getAllDocumentIds', () => {
    it('should return all document IDs', async () => {
      const doc1: StoredDocument = {
        id: 'doc-1',
        meta: {
          title: 'Doc 1',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        yjsState: new Uint8Array([1]),
        version: 1,
      };

      const doc2: StoredDocument = {
        id: 'doc-2',
        meta: {
          title: 'Doc 2',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        yjsState: new Uint8Array([2]),
        version: 1,
      };

      await indexedDBService.saveDocument(doc1);
      await indexedDBService.saveDocument(doc2);

      const ids = await indexedDBService.getAllDocumentIds();
      expect(ids).toHaveLength(2);
      expect(ids).toContain('doc-1');
      expect(ids).toContain('doc-2');
    });

    it('should return empty array when no documents exist', async () => {
      const ids = await indexedDBService.getAllDocumentIds();
      expect(ids).toEqual([]);
    });
  });

  describe('getAllDocuments', () => {
    it('should return all documents', async () => {
      const doc1: StoredDocument = {
        id: 'doc-1',
        meta: {
          title: 'Doc 1',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        yjsState: new Uint8Array([1]),
        version: 1,
      };

      const doc2: StoredDocument = {
        id: 'doc-2',
        meta: {
          title: 'Doc 2',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        yjsState: new Uint8Array([2]),
        version: 1,
      };

      await indexedDBService.saveDocument(doc1);
      await indexedDBService.saveDocument(doc2);

      const docs = await indexedDBService.getAllDocuments();
      expect(docs).toHaveLength(2);
    });
  });

  describe('clearAllDocuments', () => {
    it('should clear all documents', async () => {
      const doc: StoredDocument = {
        id: 'test-doc',
        meta: {
          title: 'Test',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        yjsState: new Uint8Array([1]),
        version: 1,
      };

      await indexedDBService.saveDocument(doc);
      await indexedDBService.clearAllDocuments();

      const ids = await indexedDBService.getAllDocumentIds();
      expect(ids).toEqual([]);
    });
  });

  describe('wipeDatabase', () => {
    it('should delete the current database and clear all documents', async () => {
      indexedDBService.setUserId('user-1');
      expect(indexedDBService.dbName).toBe('nextdocs-db_user-1');

      const doc: StoredDocument = {
        id: 'test-doc',
        meta: {
          title: 'Test',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        yjsState: new Uint8Array([1]),
        version: 1,
      };

      await indexedDBService.saveDocument(doc);
      await indexedDBService.wipeDatabase();

      const retrieved = await indexedDBService.getDocument('test-doc');
      expect(retrieved).toBeUndefined();

      const ids = await indexedDBService.getAllDocumentIds();
      expect(ids).toEqual([]);
    });

    it('should switch databases when userId changes', async () => {
      indexedDBService.setUserId('user-A');
      const docA: StoredDocument = {
        id: 'doc-A',
        meta: { title: 'A', createdAt: '', updatedAt: '' },
        yjsState: new Uint8Array([65]),
        version: 1,
      };
      await indexedDBService.saveDocument(docA);

      indexedDBService.setUserId('user-B');
      const docB: StoredDocument = {
        id: 'doc-B',
        meta: { title: 'B', createdAt: '', updatedAt: '' },
        yjsState: new Uint8Array([66]),
        version: 1,
      };
      await indexedDBService.saveDocument(docB);

      expect(await indexedDBService.getDocument('doc-B')).toBeDefined();
      expect(await indexedDBService.getDocument('doc-A')).toBeUndefined();

      indexedDBService.setUserId('user-A');
      expect(await indexedDBService.getDocument('doc-A')).toBeDefined();
      expect(await indexedDBService.getDocument('doc-B')).toBeUndefined();
    });

    it('should honor the latest user context after rapid user switches', async () => {
      indexedDBService.setUserId('rapid-user-A');
      await indexedDBService.saveDocument({
        id: 'doc-rapid-A',
        meta: { title: 'A', createdAt: '', updatedAt: '' },
        yjsState: new Uint8Array([1]),
        version: 1,
      });

      indexedDBService.setUserId('rapid-user-B');
      indexedDBService.setUserId('rapid-user-C');
      indexedDBService.setUserId('rapid-user-B');

      await indexedDBService.saveDocument({
        id: 'doc-rapid-B',
        meta: { title: 'B', createdAt: '', updatedAt: '' },
        yjsState: new Uint8Array([2]),
        version: 1,
      });

      expect(indexedDBService.dbName).toBe('nextdocs-db_rapid-user-B');
      expect(await indexedDBService.getDocument('doc-rapid-B')).toBeDefined();

      indexedDBService.setUserId('rapid-user-A');
      expect(await indexedDBService.getDocument('doc-rapid-B')).toBeUndefined();
      expect(await indexedDBService.getDocument('doc-rapid-A')).toBeDefined();
    });
  });

  describe('isAvailable', () => {
    it('should return true when IndexedDB is supported', () => {
      expect(indexedDBService.isAvailable()).toBe(true);
    });
  });
});
