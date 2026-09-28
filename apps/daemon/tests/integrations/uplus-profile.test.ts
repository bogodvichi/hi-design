import { describe, expect, it, vi } from 'vitest';

import {
  encryptUplusPassword,
  fetchUplusAvatarOnLogin,
} from '../../src/integrations/uplus-profile.js';

describe('UPlus avatar enrichment during OA login', () => {
  it('matches the UPlus PBKDF2 and AES password protocol', () => {
    expect(encryptUplusPassword('example-password')).toBe(
      'nAFTJ4tOAi9KGjO6NqQrxuCm765jEvWgYWKxYpDcQNI=',
    );
  });

  it('returns only the matching user avatar without exposing the UPlus token', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      code: 1,
      data: {
        token: 'must-not-leave-this-response',
        list: [{
          user_name: 'Alice',
          avatar_url: '/uploads/avatar/alice.png',
        }],
      },
    }), { status: 200 }));

    await expect(fetchUplusAvatarOnLogin('alice', 'example-password', { request })).resolves.toEqual({
      ok: true,
      avatarUrl: 'http://uplus.hikvision.com.cn/uploads/avatar/alice.png',
    });

    expect(request).toHaveBeenCalledTimes(1);
    const init = request.mock.calls[0]?.[1];
    const body = new URLSearchParams(String(init?.body));
    expect(body.get('username')).toBe('alice');
    expect(body.get('password')).toBe(encryptUplusPassword('example-password'));
    expect(String(init?.body)).not.toContain('example-password');
  });

  it('fails closed when UPlus returns another user', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      code: 1,
      data: {
        list: [{
          user_name: 'bob',
          avatar_url: 'https://assets.example/bob.jpg',
        }],
      },
    }), { status: 200 }));

    await expect(fetchUplusAvatarOnLogin('alice', 'example-password', { request }))
      .resolves.toEqual({ ok: false });
  });

  it('rejects non-http avatar schemes', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      code: 1,
      data: {
        list: [{
          user_name: 'alice',
          avatar_url: 'javascript:alert(1)',
        }],
      },
    }), { status: 200 }));

    await expect(fetchUplusAvatarOnLogin('alice', 'example-password', { request })).resolves.toEqual({
      ok: true,
      avatarUrl: null,
    });
  });
});
