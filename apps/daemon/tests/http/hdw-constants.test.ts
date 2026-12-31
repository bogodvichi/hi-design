import { describe, expect, it } from 'vitest';
import {
  resolveHdwAddress,
  resolveHdwSharePublicBase,
} from '../../src/http/hdw-constants.js';

describe('HDW environment routing', () => {
  it('routes development to the same remote gateway as production', () => {
    expect(resolveHdwAddress({ NODE_ENV: 'development' })).toEqual({
      baseUrl: 'https://pixso.hikvision.com.cn',
      pathPrefix: '/hik-plugin/hidesign-web/hdw',
    });
  });

  it('routes production to the same remote 7002 gateway', () => {
    expect(resolveHdwAddress({ NODE_ENV: 'production' })).toEqual({
      baseUrl: 'https://pixso.hikvision.com.cn',
      pathPrefix: '/hik-plugin/hidesign-web/hdw',
    });
  });

  it.each(['development', 'production'])('preserves an explicit packaged or acceptance override in %s', (mode) => {
    expect(resolveHdwAddress({ NODE_ENV: mode, OD_HDW_PATH_PREFIX: ' /custom/hdw ' }).pathPrefix)
      .toBe('/custom/hdw');
  });

  it.each(['development', 'production'])('uses an explicit base URL override in %s', (mode) => {
    expect(resolveHdwAddress({
      NODE_ENV: mode,
      OD_HDW_BASE_URL: ' http://hidesign.hikvision.com.cn ',
      OD_HDW_PATH_PREFIX: '/hdw',
    })).toEqual({
      baseUrl: 'http://hidesign.hikvision.com.cn',
      pathPrefix: '/hdw',
    });
  });

  it('normalizes trailing slashes in the base URL override', () => {
    expect(resolveHdwAddress({
      NODE_ENV: 'production',
      OD_HDW_BASE_URL: 'http://hidesign.hikvision.com.cn///',
    }).baseUrl).toBe('http://hidesign.hikvision.com.cn');
  });
});

describe('HDW share public base', () => {
  it('derives the development share base from the HDW gateway mount path', () => {
    expect(resolveHdwSharePublicBase({ NODE_ENV: 'development' })).toBe(
      'https://pixso.hikvision.com.cn/hik-plugin/hidesign-web',
    );
  });

  it('derives the production share base from the HDW gateway mount path', () => {
    expect(resolveHdwSharePublicBase({ NODE_ENV: 'production' })).toBe(
      'https://pixso.hikvision.com.cn/hik-plugin/hidesign-web',
    );
  });

  it('uses an explicit HDW path prefix override', () => {
    expect(resolveHdwSharePublicBase({
      NODE_ENV: 'production',
      OD_HDW_PATH_PREFIX: '/custom/hdw',
    })).toBe('https://pixso.hikvision.com.cn/custom');
  });

  it('normalizes trailing slashes in the path prefix', () => {
    expect(resolveHdwSharePublicBase({
      NODE_ENV: 'production',
      OD_HDW_PATH_PREFIX: ' /custom/hdw/// ',
    })).toBe('https://pixso.hikvision.com.cn/custom');
  });

  it('uses the packaged base URL override with a /hdw prefix', () => {
    expect(resolveHdwSharePublicBase({
      NODE_ENV: 'production',
      OD_HDW_BASE_URL: 'http://hidesign.hikvision.com.cn',
      OD_HDW_PATH_PREFIX: '/hdw',
    })).toBe('http://hidesign.hikvision.com.cn');
  });
});
