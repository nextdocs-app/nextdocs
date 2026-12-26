import {
  readPendingSyncEdits,
  writePendingSyncEdits,
  markPendingSyncEdits,
  incrementPendingSyncEdits,
  clearPendingSyncEdits,
  readPendingIconCoverPatch,
  readPendingPageWidthQueuedAt,
  mergePendingIconCoverPatch,
  clearPendingIconCoverPatch,
  readPendingMetaPatch,
  writePendingMetaPatch,
  clearPendingMetaPatch,
  PENDING_SYNC_EVENT,
} from '../../../lib/offline-sync.util';

describe('offline-sync.util', () => {
  const documentId = 'test-doc-123';
  const storageKey = `nextdocs:pending-sync:${documentId}`;

  beforeEach(() => {
    window.localStorage.clear();
    jest.clearAllMocks();
  });

  describe('readPendingSyncEdits', () => {
    it('returns 0 if no value in localStorage', () => {
      expect(readPendingSyncEdits(documentId)).toBe(0);
    });

    it('returns the parsed number from localStorage', () => {
      window.localStorage.setItem(storageKey, '5');
      expect(readPendingSyncEdits(documentId)).toBe(5);
    });

    it('returns 0 if value is not a valid number', () => {
      window.localStorage.setItem(storageKey, 'not-a-number');
      expect(readPendingSyncEdits(documentId)).toBe(0);
    });

    it('returns 0 if value is <= 0', () => {
      window.localStorage.setItem(storageKey, '0');
      expect(readPendingSyncEdits(documentId)).toBe(0);
      window.localStorage.setItem(storageKey, '-1');
      expect(readPendingSyncEdits(documentId)).toBe(0);
    });
  });

  describe('writePendingSyncEdits', () => {
    it('saves the value to localStorage', () => {
      writePendingSyncEdits(documentId, 10);
      expect(window.localStorage.getItem(storageKey)).toBe('10');
    });

    it('removes the key from localStorage if value is <= 0', () => {
      window.localStorage.setItem(storageKey, '5');
      writePendingSyncEdits(documentId, 0);
      expect(window.localStorage.getItem(storageKey)).toBeNull();
    });

    it('dispatches a PENDING_SYNC_EVENT when updated', () => {
      const dispatchSpy = jest.spyOn(window, 'dispatchEvent');
      writePendingSyncEdits(documentId, 3);

      expect(dispatchSpy).toHaveBeenCalled();
      const event = dispatchSpy.mock.calls[0][0] as CustomEvent;
      expect(event.type).toBe(PENDING_SYNC_EVENT);
      expect(event.detail).toEqual({
        documentId,
        pendingEdits: 3,
      });
    });
  });

  describe('markPendingSyncEdits', () => {
    it('writes the value without notifying listeners', () => {
      const dispatchSpy = jest.spyOn(window, 'dispatchEvent');

      expect(markPendingSyncEdits(documentId, 4)).toBe(4);

      expect(window.localStorage.getItem(storageKey)).toBe('4');
      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    it('removes the key without notifying listeners when cleared', () => {
      const dispatchSpy = jest.spyOn(window, 'dispatchEvent');
      window.localStorage.setItem(storageKey, '2');

      markPendingSyncEdits(documentId, 0);

      expect(window.localStorage.getItem(storageKey)).toBeNull();
      expect(dispatchSpy).not.toHaveBeenCalled();
    });
  });

  describe('incrementPendingSyncEdits', () => {
    it('increments the current value', () => {
      window.localStorage.setItem(storageKey, '2');
      incrementPendingSyncEdits(documentId, 1);
      expect(window.localStorage.getItem(storageKey)).toBe('3');
    });

    it('defaults to incrementing by 1', () => {
      window.localStorage.setItem(storageKey, '5');
      incrementPendingSyncEdits(documentId);
      expect(window.localStorage.getItem(storageKey)).toBe('6');
    });

    it('works starting from zero', () => {
      incrementPendingSyncEdits(documentId, 5);
      expect(window.localStorage.getItem(storageKey)).toBe('5');
    });
  });

  describe('clearPendingSyncEdits', () => {
    it('sets the value to 0 and removes from storage', () => {
      window.localStorage.setItem(storageKey, '10');
      clearPendingSyncEdits(documentId);
      expect(window.localStorage.getItem(storageKey)).toBeNull();
    });
  });

  describe('pending icon/cover patch', () => {
    const patchKey = `nextdocs:pending-icon-cover:${documentId}`;
    const clearIcon = { type: null, value: null };
    const cover = {
      type: 'upload',
      value: '11111111-2222-4333-8444-555555555555',
      position: 0.25,
    };

    it('reads null when nothing is queued', () => {
      expect(readPendingIconCoverPatch(documentId)).toBeNull();
    });

    it('keeps a clear payload, the shape the meta cannot express', () => {
      mergePendingIconCoverPatch(documentId, { icon: clearIcon });
      expect(readPendingIconCoverPatch(documentId)).toEqual({ icon: clearIcon });
    });

    it('merges an icon edit and a later cover edit into one patch', () => {
      mergePendingIconCoverPatch(documentId, { icon: { type: 'emoji', value: '📝' } });
      mergePendingIconCoverPatch(documentId, { cover });

      expect(readPendingIconCoverPatch(documentId)).toEqual({
        icon: { type: 'emoji', value: '📝' },
        cover,
      });
    });

    it('replaces the earlier value for the same key', () => {
      mergePendingIconCoverPatch(documentId, { icon: { type: 'emoji', value: '📝' } });
      mergePendingIconCoverPatch(documentId, { icon: clearIcon });

      expect(readPendingIconCoverPatch(documentId)).toEqual({ icon: clearIcon });
    });

    it('writes nothing for a merge that changes neither key', () => {
      mergePendingIconCoverPatch(documentId, {});
      expect(window.localStorage.getItem(patchKey)).toBeNull();
    });

    it('treats unreadable queued state as nothing to replay', () => {
      window.localStorage.setItem(patchKey, '{not json');
      expect(readPendingIconCoverPatch(documentId)).toBeNull();
    });

    it('ignores a payload that is not an object', () => {
      window.localStorage.setItem(patchKey, '7');
      expect(readPendingIconCoverPatch(documentId)).toBeNull();
    });

    it('drops the patch once it has been replayed', () => {
      mergePendingIconCoverPatch(documentId, { icon: clearIcon });
      clearPendingIconCoverPatch(documentId);

      expect(readPendingIconCoverPatch(documentId)).toBeNull();
      expect(window.localStorage.getItem(patchKey)).toBeNull();
    });

    it('removes only the keys a rejected replay carried', () => {
      mergePendingIconCoverPatch(documentId, { icon: clearIcon });
      mergePendingIconCoverPatch(documentId, { cover });

      // The icon replay is refused, but a cover edit queued while it was in flight
      // is a newer, unsubmitted change and must stay eligible for REST.
      expect(clearPendingIconCoverPatch(documentId, { icon: clearIcon })).toBe(false);
      expect(readPendingIconCoverPatch(documentId)).toEqual({ cover });
    });

    it('removes a replayed value only while it is still the queued one', () => {
      mergePendingIconCoverPatch(documentId, { icon: { type: 'emoji', value: '📝' } });
      const replayed = { icon: { type: 'emoji', value: '📝' } };
      mergePendingIconCoverPatch(documentId, { icon: { type: 'emoji', value: '❌' } });

      expect(clearPendingIconCoverPatch(documentId, replayed)).toBe(false);
      expect(readPendingIconCoverPatch(documentId)).toEqual({
        icon: { type: 'emoji', value: '❌' },
      });
    });

    it('merges and clears pageWidth without leaking its timestamp into the PATCH body', () => {
      mergePendingIconCoverPatch(documentId, { icon: { type: 'emoji', value: '📝' } });
      mergePendingIconCoverPatch(documentId, { pageWidth: 'WIDE' });

      expect(readPendingIconCoverPatch(documentId)).toEqual({
        icon: { type: 'emoji', value: '📝' },
        pageWidth: 'WIDE',
      });
      expect(readPendingPageWidthQueuedAt(documentId)).toBeGreaterThan(0);

      // Clearing only pageWidth keeps icon queued and removes the timestamp key.
      expect(clearPendingIconCoverPatch(documentId, { pageWidth: 'WIDE' })).toBe(false);
      expect(readPendingIconCoverPatch(documentId)).toEqual({
        icon: { type: 'emoji', value: '📝' },
      });
      expect(readPendingPageWidthQueuedAt(documentId)).toBe(0);

      // Clearing the last field returns true so the marker can be acknowledged.
      expect(clearPendingIconCoverPatch(documentId, { icon: { type: 'emoji', value: '📝' } })).toBe(
        true
      );
      expect(readPendingIconCoverPatch(documentId)).toBeNull();
    });

    it('drops invalid pageWidth values on read and keeps pageWidth out of the title queue', () => {
      window.localStorage.setItem(
        `nextdocs:pending-icon-cover:${documentId}`,
        JSON.stringify({ pageWidth: 'GIANT' })
      );
      expect(readPendingIconCoverPatch(documentId)).toBeNull();

      mergePendingIconCoverPatch(documentId, { pageWidth: 'FULL' });
      expect(readPendingMetaPatch('user-a', documentId)).toBeNull();
    });

    it('drops any stale pageWidth timestamp if storing the new timestamp fails', () => {
      mergePendingIconCoverPatch(documentId, { pageWidth: 'WIDE' });
      expect(readPendingPageWidthQueuedAt(documentId)).toBeGreaterThan(0);

      const originalSetItem = Storage.prototype.setItem;
      const quotaSpy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string
      ) {
        if (key === `nextdocs:pending-page-width-at:${documentId}`) {
          throw new Error('QuotaExceededError');
        }
        originalSetItem.call(this, key, value);
      });

      try {
        mergePendingIconCoverPatch(documentId, { pageWidth: 'FULL' });
      } finally {
        quotaSpy.mockRestore();
      }

      expect(readPendingIconCoverPatch(documentId)).toEqual({ pageWidth: 'FULL' });
      expect(readPendingPageWidthQueuedAt(documentId)).toBe(0);
    });
  });

  describe('pending metadata patch', () => {
    const legacyKey = `nextdocs:pending-meta:${documentId}`;

    it('scopes a queued title to the account that wrote it', () => {
      writePendingMetaPatch('user-a', documentId, { title: 'Mine' });

      expect(readPendingMetaPatch('user-a', documentId)).toEqual({ title: 'Mine' });
      expect(readPendingMetaPatch('user-b', documentId)).toBeNull();
    });

    it('ignores a legacy unscoped title instead of replaying it', () => {
      window.localStorage.setItem(legacyKey, JSON.stringify({ title: 'Legacy' }));

      expect(readPendingMetaPatch('user-a', documentId)).toBeNull();
      expect(readPendingMetaPatch('public', documentId)).toBeNull();
    });

    it('keeps a newer queued title when an older replay is acknowledged', () => {
      writePendingMetaPatch('user-a', documentId, { title: 'First' });
      writePendingMetaPatch('user-a', documentId, { title: 'Second' });

      clearPendingMetaPatch('user-a', documentId, 'First');
      expect(readPendingMetaPatch('user-a', documentId)).toEqual({ title: 'Second' });

      clearPendingMetaPatch('user-a', documentId, 'Second');
      expect(readPendingMetaPatch('user-a', documentId)).toBeNull();
    });
  });
});
