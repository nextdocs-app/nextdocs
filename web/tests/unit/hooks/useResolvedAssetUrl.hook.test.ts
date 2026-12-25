import { renderHook, waitFor, act } from '@testing-library/react';
import { attachmentService } from '../../../services/attachment.service';
import { useResolvedAssetUrl } from '../../../hooks/useResolvedAssetUrl.hook';
import type { ResolvableAsset } from '../../../hooks/useResolvedAssetUrl.hook';
import { useNetworkStatus } from '../../../hooks/useNetworkStatus.hook';

jest.mock('../../../hooks/useNetworkStatus.hook', () => ({
  useNetworkStatus: jest.fn(() => ({ isOnline: true, isOffline: false })),
}));

const API_BASE = 'http://localhost:8080';
const uploadAsset: ResolvableAsset = {
  type: 'upload',
  value: '12345678-1234-1234-1234-123456789012',
};
const storedUrl = `/api/v1/attachments/${uploadAsset.value}`;

function makeJwt(sub: string, iat: number): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub, iat, exp: iat + 900 })}.sig`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
    }
  });
}

describe('useResolvedAssetUrl', () => {
  const originalFetch = global.fetch;
  let resolveSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    attachmentService.resetAttachmentUrlCache();
    (useNetworkStatus as jest.Mock).mockReturnValue({ isOnline: true, isOffline: false });
    resolveSpy = jest.spyOn(attachmentService, 'resolveAttachmentUrl');
  });

  afterEach(() => {
    resolveSpy.mockRestore();
    global.fetch = originalFetch;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('does not attempt a resolution while offline', async () => {
    (useNetworkStatus as jest.Mock).mockReturnValue({ isOnline: false, isOffline: true });
    resolveSpy.mockResolvedValue('https://signed.example/x');

    const { result } = renderHook(() => useResolvedAssetUrl(uploadAsset, 'token'));

    await act(async () => {
      await Promise.resolve();
    });

    expect(resolveSpy).not.toHaveBeenCalled();
    expect(result.current).toBeNull();
  });

  it('retries an offline failure on reconnect', async () => {
    const networkState = { isOnline: false, isOffline: true };
    (useNetworkStatus as jest.Mock).mockImplementation(() => networkState);
    // No rejection queued: while offline the hook never attempts a resolution.
    resolveSpy.mockResolvedValue('https://signed.example/reconnected');

    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const { result, rerender } = renderHook(() => useResolvedAssetUrl(uploadAsset, 'token'));

      await act(async () => {
        await Promise.resolve();
      });

      // Offline: no attempt at all, so no failure to show.
      expect(resolveSpy).not.toHaveBeenCalled();

      networkState.isOnline = true;
      networkState.isOffline = false;
      rerender();

      await waitFor(() => {
        expect(result.current).toBe('https://signed.example/reconnected');
      });
      expect(resolveSpy).toHaveBeenCalledTimes(1);
    } finally {
      consoleWarnSpy.mockRestore();
    }
  });

  it('returns link values directly without resolving', () => {
    resolveSpy.mockImplementation(jest.fn());

    const { result } = renderHook(() =>
      useResolvedAssetUrl({ type: 'link', value: 'https://cdn.example/x.jpg' }, null)
    );

    expect(result.current).toBe('https://cdn.example/x.jpg');
    expect(resolveSpy).not.toHaveBeenCalled();
  });

  it('keeps the resolved URL without flashing or re-fetching when the JWT rotates for the same user', async () => {
    resolveSpy.mockRestore();
    const now = 1_700_000_000_000;
    jest.spyOn(Date, 'now').mockReturnValue(now);
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse({
        success: true,
        data: {
          url: `${storedUrl}/file?exp=${now / 1000 + 1200}&sig=stable`,
          expiresAt: now / 1000 + 1200,
        },
        error: null,
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    const firstToken = makeJwt('user-1', 1_700_000_000);
    const rotatedToken = makeJwt('user-1', 1_700_000_840);

    const { result, rerender } = renderHook(
      ({ token }: { token: string | null }) => useResolvedAssetUrl(uploadAsset, token),
      { initialProps: { token: firstToken } }
    );

    await waitFor(() => {
      expect(result.current).toBe(
        `${API_BASE}${storedUrl}/file?exp=${now / 1000 + 1200}&sig=stable`
      );
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    rerender({ token: rotatedToken });
    // Must stay resolved on the very render where the token rotates (no null flash).
    expect(result.current).toBe(`${API_BASE}${storedUrl}/file?exp=${now / 1000 + 1200}&sig=stable`);

    await flushMicrotasks();

    expect(result.current).toBe(`${API_BASE}${storedUrl}/file?exp=${now / 1000 + 1200}&sig=stable`);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('renews an expired cached URL on same-user JWT rotation without flashing null', async () => {
    resolveSpy.mockRestore();
    const now = 1_700_000_000_000;
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(now);
    let resolveSecondFetch: (response: Response) => void = () => {};
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            url: `${storedUrl}/file?exp=${now / 1000 + 1200}&sig=first`,
            expiresAt: now / 1000 + 1200,
          },
          error: null,
        })
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveSecondFetch = resolve;
          })
      );
    global.fetch = fetchMock as unknown as typeof fetch;
    const firstToken = makeJwt('user-1', 1_700_000_000);
    const rotatedToken = makeJwt('user-1', 1_700_001_680);

    const { result, rerender } = renderHook(
      ({ token }: { token: string | null }) => useResolvedAssetUrl(uploadAsset, token),
      { initialProps: { token: firstToken } }
    );

    await waitFor(() => {
      expect(result.current).toBe(
        `${API_BASE}${storedUrl}/file?exp=${now / 1000 + 1200}&sig=first`
      );
    });

    // Advance past the 19-minute refresh margin before the rotated token arrives.
    dateSpy.mockReturnValue(now + 21 * 60_000);
    rerender({ token: rotatedToken });

    // Keep showing the previous URL until the replacement finishes resolving.
    expect(result.current).toBe(`${API_BASE}${storedUrl}/file?exp=${now / 1000 + 1200}&sig=first`);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe(`Bearer ${rotatedToken}`);

    await act(async () => {
      resolveSecondFetch(
        jsonResponse({
          success: true,
          data: {
            url: `${storedUrl}/file?exp=${now / 1000 + 2460}&sig=second`,
            expiresAt: now / 1000 + 2460,
          },
          error: null,
        })
      );
    });

    await waitFor(() => {
      expect(result.current).toBe(
        `${API_BASE}${storedUrl}/file?exp=${now / 1000 + 2460}&sig=second`
      );
    });
  });

  it('proactively renews a cached signed URL at its refresh margin without flashing null', async () => {
    resolveSpy.mockRestore();
    jest.useFakeTimers();
    const now = 1_700_000_000_000;
    jest.setSystemTime(now);
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { url: '/first', expiresAt: now / 1000 + 20 * 60 },
          error: null,
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { url: '/second', expiresAt: now / 1000 + 39 * 60 },
          error: null,
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { url: '/third', expiresAt: now / 1000 + 58 * 60 },
          error: null,
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;
    const firstToken = makeJwt('user-1', 1_700_000_000);
    const rotatedToken = makeJwt('user-1', 1_700_000_840);

    const { result, rerender } = renderHook(
      ({ token }: { token: string | null }) => useResolvedAssetUrl(uploadAsset, token),
      { initialProps: { token: firstToken } }
    );

    await flushMicrotasks();
    expect(result.current).toBe(`${API_BASE}/first`);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Silent JWT rotation at 14m reuses the cached URL with zero extra fetch.
    await act(async () => {
      jest.advanceTimersByTime(14 * 60_000);
    });
    rerender({ token: rotatedToken });
    await flushMicrotasks();
    expect(result.current).toBe(`${API_BASE}/first`);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Reaching the 19m refresh margin silently re-mints using the latest token.
    await act(async () => {
      jest.advanceTimersByTime(5 * 60_000);
    });
    await flushMicrotasks();
    expect(result.current).toBe(`${API_BASE}/second`);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe(`Bearer ${rotatedToken}`);

    // The replacement also schedules its own renewal timer at 38m.
    await act(async () => {
      jest.advanceTimersByTime(19 * 60_000);
    });
    await flushMicrotasks();
    expect(result.current).toBe(`${API_BASE}/third`);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('proactively renews a cached signed URL for an anonymous viewer', async () => {
    resolveSpy.mockRestore();
    jest.useFakeTimers();
    const now = 1_700_000_000_000;
    jest.setSystemTime(now);
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { url: '/guest-first', expiresAt: now / 1000 + 20 * 60 },
          error: null,
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { url: '/guest-second', expiresAt: now / 1000 + 39 * 60 },
          error: null,
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = renderHook(() => useResolvedAssetUrl(uploadAsset, null));

    await flushMicrotasks();
    expect(result.current).toBe(`${API_BASE}/guest-first`);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(19 * 60_000);
    });
    await flushMicrotasks();
    expect(result.current).toBe(`${API_BASE}/guest-second`);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBeUndefined();
  });

  it('skips proactive renewal while offline and cleans up the timer on unmount', async () => {
    resolveSpy.mockRestore();
    jest.useFakeTimers();
    const now = 1_700_000_000_000;
    jest.setSystemTime(now);
    const networkState = { isOnline: true, isOffline: false };
    (useNetworkStatus as jest.Mock).mockImplementation(() => networkState);
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { url: '/first', expiresAt: now / 1000 + 20 * 60 },
          error: null,
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { url: '/second', expiresAt: now / 1000 + 39 * 60 },
          error: null,
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result, rerender, unmount } = renderHook(() => useResolvedAssetUrl(uploadAsset, null));

    await flushMicrotasks();
    expect(result.current).toBe(`${API_BASE}/first`);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    networkState.isOnline = false;
    networkState.isOffline = true;
    rerender();
    await act(async () => {
      jest.advanceTimersByTime(19 * 60_000);
    });
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    networkState.isOnline = true;
    networkState.isOffline = false;
    rerender();
    await flushMicrotasks();
    expect(result.current).toBe(`${API_BASE}/second`);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    unmount();
    await act(async () => {
      jest.advanceTimersByTime(20 * 60_000);
    });
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not schedule a renewal timer when the delay is non-positive or exceeds the timer cap', async () => {
    resolveSpy.mockRestore();
    jest.useFakeTimers();
    const now = 1_700_000_000_000;
    jest.setSystemTime(now);
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { url: '/short', expiresAt: now / 1000 + 30 },
          error: null,
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { url: '/far-future', expiresAt: now / 1000 + 30 * 24 * 60 * 60 },
          error: null,
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const first = renderHook(() => useResolvedAssetUrl(uploadAsset, null));
    await flushMicrotasks();
    expect(first.result.current).toBe(`${API_BASE}/short`);
    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    first.unmount();

    attachmentService.resetAttachmentUrlCache();
    const second = renderHook(() => useResolvedAssetUrl(uploadAsset, null));
    await flushMicrotasks();
    expect(second.result.current).toBe(`${API_BASE}/far-future`);
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    second.unmount();
  });

  it('clears and re-resolves when the identity changes', async () => {
    const userOneToken = makeJwt('user-1', 1_700_000_000);
    const userTwoToken = makeJwt('user-2', 1_700_000_000);
    resolveSpy
      .mockResolvedValueOnce('https://signed.example/guest')
      .mockResolvedValueOnce('https://signed.example/user-1')
      .mockResolvedValueOnce('https://signed.example/user-2');

    const { result, rerender } = renderHook(
      ({ token }: { token: string | null }) => useResolvedAssetUrl(uploadAsset, token),
      { initialProps: { token: null as string | null } }
    );

    await waitFor(() => {
      expect(result.current).toBe('https://signed.example/guest');
    });

    rerender({ token: userOneToken });
    expect(result.current).toBeNull();
    await waitFor(() => {
      expect(result.current).toBe('https://signed.example/user-1');
    });

    rerender({ token: userTwoToken });
    expect(result.current).toBeNull();
    await waitFor(() => {
      expect(result.current).toBe('https://signed.example/user-2');
    });

    expect(resolveSpy).toHaveBeenCalledTimes(3);
  });

  it.each([401, 404])(
    'recovers from a settled %i failure when the JWT rotates for the same user without retrying an unchanged token',
    async (status) => {
      resolveSpy.mockRestore();
      const expiredToken = makeJwt('user-1', 1_700_000_000);
      const refreshedToken = makeJwt('user-1', 1_700_000_900);
      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({ success: false, data: null, error: 'Failed' }, status)
        )
        .mockResolvedValueOnce(
          jsonResponse({
            success: true,
            data: { url: '/healed', expiresAt: 4_102_444_800 },
            error: null,
          })
        );
      global.fetch = fetchMock as unknown as typeof fetch;
      const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      try {
        const { result, rerender } = renderHook(
          ({ token }: { token: string | null }) => useResolvedAssetUrl(uploadAsset, token),
          { initialProps: { token: expiredToken } }
        );

        await waitFor(() => {
          expect(fetchMock).toHaveBeenCalledTimes(1);
        });
        expect(result.current).toBeNull();

        // An unchanged credential must never retry indefinitely.
        rerender({ token: expiredToken });
        await flushMicrotasks();
        expect(fetchMock).toHaveBeenCalledTimes(1);

        rerender({ token: refreshedToken });

        await waitFor(() => {
          expect(result.current).toBe(`${API_BASE}/healed`);
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe(`Bearer ${refreshedToken}`);
      } finally {
        consoleWarnSpy.mockRestore();
      }
    }
  );

  it('stops after one retry when the rotated JWT also fails with 404', async () => {
    resolveSpy.mockRestore();
    const expiredToken = makeJwt('user-1', 1_700_000_000);
    const refreshedToken = makeJwt('user-1', 1_700_000_900);
    const fetchMock = jest
      .fn()
      .mockResolvedValue(jsonResponse({ success: false, data: null, error: 'Not found' }, 404));
    global.fetch = fetchMock as unknown as typeof fetch;
    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const { result, rerender } = renderHook(
        ({ token }: { token: string | null }) => useResolvedAssetUrl(uploadAsset, token),
        { initialProps: { token: expiredToken } }
      );

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });

      rerender({ token: refreshedToken });
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(2);
      });

      rerender({ token: refreshedToken });
      await flushMicrotasks();
      expect(result.current).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      consoleWarnSpy.mockRestore();
    }
  });

  it.each([401, 404])(
    'retries once if a rotated JWT arrived while a %i failure was in flight',
    async (status) => {
      resolveSpy.mockRestore();
      const expiredToken = makeJwt('user-1', 1_700_000_000);
      const refreshedToken = makeJwt('user-1', 1_700_000_900);
      let resolveFirstFetch: (response: Response) => void = () => {};
      const fetchMock = jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              resolveFirstFetch = resolve;
            })
        )
        .mockResolvedValueOnce(
          jsonResponse({
            success: true,
            data: { url: '/healed-in-flight', expiresAt: 4_102_444_800 },
            error: null,
          })
        );
      global.fetch = fetchMock as unknown as typeof fetch;
      const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      try {
        const { result, rerender } = renderHook(
          ({ token }: { token: string | null }) => useResolvedAssetUrl(uploadAsset, token),
          { initialProps: { token: expiredToken } }
        );

        expect(fetchMock).toHaveBeenCalledTimes(1);

        // Token rotates while the initial request is still pending: joins in-flight request.
        rerender({ token: refreshedToken });
        await flushMicrotasks();
        expect(fetchMock).toHaveBeenCalledTimes(1);

        // Now the initial request fails with 401/404; the joined promise retries once.
        await act(async () => {
          resolveFirstFetch(jsonResponse({ success: false, data: null, error: 'Failed' }, status));
        });

        await waitFor(() => {
          expect(result.current).toBe(`${API_BASE}/healed-in-flight`);
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe(`Bearer ${refreshedToken}`);
      } finally {
        consoleWarnSpy.mockRestore();
      }
    }
  );

  it('clears stale failure state when switching assets so returning triggers only one fetch', async () => {
    resolveSpy.mockRestore();
    const otherAsset: ResolvableAsset = {
      type: 'upload',
      value: '87654321-4321-4321-4321-210987654321',
    };
    const expiredToken = makeJwt('user-1', 1_700_000_000);
    const refreshedToken = makeJwt('user-1', 1_700_000_900);
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ success: false, data: null, error: 'Unauthorized' }, 401)
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { url: '/other', expiresAt: 4_102_444_800 },
          error: null,
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { url: '/first-returned', expiresAt: 4_102_444_800 },
          error: null,
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;
    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const { result, rerender } = renderHook(
        ({ asset, token }: { asset: ResolvableAsset; token: string | null }) =>
          useResolvedAssetUrl(asset, token),
        { initialProps: { asset: uploadAsset, token: expiredToken } }
      );

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });

      rerender({ asset: otherAsset, token: expiredToken });
      await waitFor(() => {
        expect(result.current).toBe(`${API_BASE}/other`);
      });

      rerender({ asset: otherAsset, token: refreshedToken });
      rerender({ asset: uploadAsset, token: refreshedToken });

      await waitFor(() => {
        expect(result.current).toBe(`${API_BASE}/first-returned`);
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      consoleWarnSpy.mockRestore();
    }
  });

  it('uses the latest rotated JWT when retrying after reconnecting', async () => {
    const networkState = { isOnline: false, isOffline: true };
    (useNetworkStatus as jest.Mock).mockImplementation(() => networkState);
    const firstToken = makeJwt('user-1', 1_700_000_000);
    const rotatedToken = makeJwt('user-1', 1_700_000_840);
    resolveSpy.mockResolvedValue('https://signed.example/reconnected');

    const { result, rerender } = renderHook(
      ({ token }: { token: string | null }) => useResolvedAssetUrl(uploadAsset, token),
      { initialProps: { token: firstToken } }
    );

    rerender({ token: rotatedToken });
    networkState.isOnline = true;
    networkState.isOffline = false;
    rerender({ token: rotatedToken });

    await waitFor(() => {
      expect(result.current).toBe('https://signed.example/reconnected');
    });
    expect(resolveSpy).toHaveBeenCalledTimes(1);
    expect(resolveSpy).toHaveBeenCalledWith(storedUrl, rotatedToken);
  });
});
