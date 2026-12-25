import { renderHook, waitFor, act } from '@testing-library/react';
import { attachmentService, AttachmentServiceApiError } from '../../../services/attachment.service';
import { useResolvedAssetUrl } from '../../../hooks/useResolvedAssetUrl.hook';
import type { ResolvableAsset } from '../../../hooks/useResolvedAssetUrl.hook';
import { useNetworkStatus } from '../../../hooks/useNetworkStatus.hook';

jest.mock('../../../hooks/useNetworkStatus.hook', () => ({
  useNetworkStatus: jest.fn(() => ({ isOnline: true, isOffline: false })),
}));

const uploadAsset: ResolvableAsset = {
  type: 'upload',
  value: '12345678-1234-1234-1234-123456789012',
};

function makeJwt(sub: string, iat: number): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub, iat, exp: iat + 900 })}.sig`;
}

describe('useResolvedAssetUrl', () => {
  let resolveSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    (useNetworkStatus as jest.Mock).mockReturnValue({ isOnline: true, isOffline: false });
    resolveSpy = jest.spyOn(attachmentService, 'resolveAttachmentUrl');
  });

  afterEach(() => {
    resolveSpy.mockRestore();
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
    const firstToken = makeJwt('user-1', 1_700_000_000);
    const rotatedToken = makeJwt('user-1', 1_700_000_840);
    resolveSpy.mockResolvedValue('https://signed.example/stable');

    const { result, rerender } = renderHook(
      ({ token }: { token: string | null }) => useResolvedAssetUrl(uploadAsset, token),
      { initialProps: { token: firstToken } }
    );

    await waitFor(() => {
      expect(result.current).toBe('https://signed.example/stable');
    });
    expect(resolveSpy).toHaveBeenCalledTimes(1);

    rerender({ token: rotatedToken });
    // Must stay resolved on the very render where the token rotates (no null flash).
    expect(result.current).toBe('https://signed.example/stable');

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current).toBe('https://signed.example/stable');
    expect(resolveSpy).toHaveBeenCalledTimes(1);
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

  it('retries with the rotated JWT after a 401 failure for the same user', async () => {
    const expiredToken = makeJwt('user-1', 1_700_000_000);
    const refreshedToken = makeJwt('user-1', 1_700_000_900);
    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      resolveSpy
        .mockRejectedValueOnce(new AttachmentServiceApiError('Unauthorized', 401))
        .mockResolvedValueOnce('https://signed.example/healed');

      const { result, rerender } = renderHook(
        ({ token }: { token: string | null }) => useResolvedAssetUrl(uploadAsset, token),
        { initialProps: { token: expiredToken } }
      );

      await waitFor(() => {
        expect(resolveSpy).toHaveBeenCalledTimes(1);
      });
      expect(result.current).toBeNull();

      rerender({ token: refreshedToken });

      await waitFor(() => {
        expect(result.current).toBe('https://signed.example/healed');
      });
      expect(resolveSpy).toHaveBeenCalledTimes(2);
      expect(resolveSpy).toHaveBeenLastCalledWith(
        `/api/v1/attachments/${uploadAsset.value}`,
        refreshedToken
      );
    } finally {
      consoleWarnSpy.mockRestore();
    }
  });

  it('retries immediately if a rotated JWT arrived while a 401 was in flight', async () => {
    const expiredToken = makeJwt('user-1', 1_700_000_000);
    const refreshedToken = makeJwt('user-1', 1_700_000_900);
    let rejectFirst: (error: unknown) => void = () => {};
    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      resolveSpy
        .mockImplementationOnce(
          () =>
            new Promise<string>((_resolve, reject) => {
              rejectFirst = reject;
            })
        )
        .mockResolvedValueOnce('https://signed.example/healed-in-flight');

      const { result, rerender } = renderHook(
        ({ token }: { token: string | null }) => useResolvedAssetUrl(uploadAsset, token),
        { initialProps: { token: expiredToken } }
      );

      expect(resolveSpy).toHaveBeenCalledTimes(1);

      // Token rotates while the initial request is still pending.
      rerender({ token: refreshedToken });
      expect(resolveSpy).toHaveBeenCalledTimes(1);

      // Now the initial request fails with 401; it must retry immediately with refreshedToken.
      await act(async () => {
        rejectFirst(new AttachmentServiceApiError('Unauthorized', 401));
      });

      await waitFor(() => {
        expect(result.current).toBe('https://signed.example/healed-in-flight');
      });
      expect(resolveSpy).toHaveBeenCalledTimes(2);
      expect(resolveSpy).toHaveBeenLastCalledWith(
        `/api/v1/attachments/${uploadAsset.value}`,
        refreshedToken
      );
    } finally {
      consoleWarnSpy.mockRestore();
    }
  });

  it('does not retry a 404 failure when the JWT rotates for the same user', async () => {
    const firstToken = makeJwt('user-1', 1_700_000_000);
    const rotatedToken = makeJwt('user-1', 1_700_000_840);
    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      resolveSpy.mockRejectedValue(new AttachmentServiceApiError('Not found', 404));

      const { result, rerender } = renderHook(
        ({ token }: { token: string | null }) => useResolvedAssetUrl(uploadAsset, token),
        { initialProps: { token: firstToken } }
      );

      await waitFor(() => {
        expect(resolveSpy).toHaveBeenCalledTimes(1);
      });
      expect(result.current).toBeNull();

      rerender({ token: rotatedToken });
      await act(async () => {
        await Promise.resolve();
      });

      expect(resolveSpy).toHaveBeenCalledTimes(1);
    } finally {
      consoleWarnSpy.mockRestore();
    }
  });

  it('clears stale 401 state when switching assets so returning triggers only one fetch', async () => {
    const otherAsset: ResolvableAsset = {
      type: 'upload',
      value: '87654321-4321-4321-4321-210987654321',
    };
    const expiredToken = makeJwt('user-1', 1_700_000_000);
    const refreshedToken = makeJwt('user-1', 1_700_000_900);
    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      resolveSpy
        .mockRejectedValueOnce(new AttachmentServiceApiError('Unauthorized', 401))
        .mockResolvedValueOnce('https://signed.example/other')
        .mockResolvedValueOnce('https://signed.example/first-returned');

      const { result, rerender } = renderHook(
        ({ asset, token }: { asset: ResolvableAsset; token: string | null }) =>
          useResolvedAssetUrl(asset, token),
        { initialProps: { asset: uploadAsset, token: expiredToken } }
      );

      await waitFor(() => {
        expect(resolveSpy).toHaveBeenCalledTimes(1);
      });

      rerender({ asset: otherAsset, token: expiredToken });
      await waitFor(() => {
        expect(result.current).toBe('https://signed.example/other');
      });

      rerender({ asset: otherAsset, token: refreshedToken });
      rerender({ asset: uploadAsset, token: refreshedToken });

      await waitFor(() => {
        expect(result.current).toBe('https://signed.example/first-returned');
      });
      expect(resolveSpy).toHaveBeenCalledTimes(3);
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
    expect(resolveSpy).toHaveBeenCalledWith(
      `/api/v1/attachments/${uploadAsset.value}`,
      rotatedToken
    );
  });
});
