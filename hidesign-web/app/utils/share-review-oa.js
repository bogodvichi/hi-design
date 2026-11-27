'use strict';

// Egg 2 loads this adapter as CommonJS. Use the same CAS form and encryption
// as the desktop OA adapter, with HTTPS required throughout the web flow.
const crypto = require('node:crypto');
const fetch = require('node-fetch');
const { validateOASession } = require('../controller/api/himind_sso');

const LOGIN_ORIGIN = 'https://sso.hikvision.com.cn';
const HICOO_ORIGIN = 'https://hicoo.hikvision.com.cn';
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCqc90wxTr7Biug8nciEMrSygRg
Yvo31+shw+gxp0LqVbVCeGklV/Mwx7HXeGbbK9HHHAORE6lDgIb7tgCPZHygA2v
JtBhlhIy2IgHDpsp8Hv0UjwCML8/6KvChE3YChPffs6UUUgwJOQiDWOe/i2dCT4
J2p/AR1kFcd2UFEGaW1QIDAQAB
-----END PUBLIC KEY-----`;

async function verifyReviewPassword(username, password) {
  const cookieJar = new Map();
  async function request(initialUrl, initialMethod, body) {
    let url = initialUrl;
    let method = initialMethod;
    for (let hop = 0; hop < 8; hop++) {
      if (![LOGIN_ORIGIN, HICOO_ORIGIN].includes(url.origin) || url.username || url.password
        || (method === 'POST' && url.origin !== LOGIN_ORIGIN)) throw new Error('Unexpected OA endpoint');
      const cookie = Array.from(cookieJar.values()).join('; ');
      const headers = { Accept: 'text/html,application/xhtml+xml', Cookie: cookie };
      if (method === 'POST') {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        headers.Origin = LOGIN_ORIGIN;
        headers.Referer = url.href;
      }
      const res = await fetch(url.href, {
        method, headers, body: method === 'POST' ? body : undefined,
        redirect: 'manual', timeout: 5000, size: 512 * 1024,
      });
      for (const header of res.headers.raw()['set-cookie'] || []) {
        const first = header.split(';', 1)[0];
        const index = first.indexOf('=');
        if (index > 0) cookieJar.set(first.slice(0, index), first);
      }
      const next = res.headers.get('location');
      if (!next || ![301, 302, 303, 307, 308].includes(res.status)) return { res, url };
      if (method === 'POST' && ![301, 302, 303].includes(res.status)) throw new Error('Unexpected OA login redirect');
      // Once CAS has issued the credentials, verify them at the userinfo API.
      if (cookieJar.has('JwtToken') && cookieJar.has('LtpaToken')) return { res, url };
      url = new URL(next, url);
      method = 'GET';
    }
    throw new Error('Too many OA redirects');
  }

  const entry = new URL('/domino/login', LOGIN_ORIGIN);
  entry.searchParams.set('RedirectTo', Buffer.from(HICOO_ORIGIN + '/algomarket/algorithmRetrieval').toString('base64'));
  const form = await request(entry, 'GET');
  if (!form.res.ok || form.url.origin !== LOGIN_ORIGIN) throw new Error('OA login unavailable');
  const html = await form.res.text();
  const lt = html.match(/name="lt"\s+value="([^"]+)"/)?.[1];
  const execution = html.match(/name="execution"\s+value="([^"]+)"/)?.[1];
  const salt = html.match(/id="salt"\s+value="([^"]+)"/)?.[1];
  if (!lt || !execution || !salt) throw new Error('Invalid OA login form');
  const input = Buffer.from(salt + password);
  if (input.length > 117) return false;
  const encrypted = crypto.publicEncrypt({
    key: PUBLIC_KEY, padding: crypto.constants.RSA_PKCS1_PADDING,
  }, input).toString('base64');
  const date = new Date();
  const formBody = new URLSearchParams({
    username, password: encrypted, lt, execution, _eventId: 'submit', ver: '2.0',
    loginForm: 'qrLoginForm', localDate: date.toISOString().slice(0, 10), fingerprint: '',
  });
  const result = await request(form.url, 'POST', formBody.toString());
  if (!cookieJar.has('JwtToken') || !cookieJar.has('LtpaToken')) {
    if (result.res.status >= 500) throw new Error('OA login unavailable');
    return false;
  }
  await validateOASession(Array.from(cookieJar.values()).join('; '), username, { httpsOnly: true });
  return true;
}

module.exports = { verifyReviewPassword };
