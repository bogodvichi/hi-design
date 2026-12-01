'use strict';

const crypto = require('node:crypto');
const fetch = require('node-fetch');
const { load } = require('cheerio');

const CAS_ORIGIN = 'https://sso.hikvision.com';
// This is the existing service identifier issued by OA's Domino login entry.
const CAS_SERVICE = 'https://sso.hikvision.com.cn/domino/dominoLogin';
const CAS_NAMESPACE = 'http://www.yale.edu/tp/cas';
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCqc90wxTr7Biug8nciEMrSygRg
Yvo31+shw+gxp0LqVbVCeGklV/Mwx7HXeGbbK9HHHAORE6lDgIb7tgCPZHygA2v
JtBhlhIy2IgHDpsp8Hv0UjwCML8/6KvChE3YChPffs6UUUgwJOQiDWOe/i2dCT4
J2p/AR1kFcd2UFEGaW1QIDAQAB
-----END PUBLIC KEY-----`;

class ReviewOaError extends Error {
  constructor(stage, message) {
    super(message);
    this.stage = stage;
  }
}

function request(url, options) {
  return fetch(url.href, { ...options, redirect: 'manual', timeout: 5000, size: 512 * 1024 });
}

async function verifyReviewPassword(username, password) {
  const loginUrl = new URL('/login', CAS_ORIGIN);
  loginUrl.searchParams.set('service', CAS_SERVICE);
  const loginPage = await request(loginUrl, { headers: { Accept: 'text/html' } });
  if (!loginPage.ok) throw new ReviewOaError('login-page-' + loginPage.status, 'OA login unavailable');
  const $ = load(await loginPage.text());
  const form = $('form#fm1');
  const action = form.attr('action');
  const lt = form.find('input[name="lt"]').attr('value');
  const execution = form.find('input[name="execution"]').attr('value');
  const salt = form.find('input#salt').attr('value');
  const session = (loginPage.headers.raw()['set-cookie'] || [])
    .map(header => header.split(';', 1)[0])
    .find(cookie => /^SESSION=[a-zA-Z0-9._~%+-]+$/.test(cookie));
  if (!lt || !execution || !salt || !session || !action
    || new URL(action, loginUrl).href !== loginUrl.href) {
    throw new ReviewOaError('login-form', 'Invalid OA login form');
  }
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
  const result = await request(loginUrl, {
    method: 'POST',
    headers: {
      Accept: 'text/html',
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: session,
      Origin: CAS_ORIGIN,
      Referer: loginUrl.href,
    },
    body: formBody.toString(),
  });
  if (result.status === 401) return false;
  if (result.status === 200 && load(await result.text())('form#fm1 input[name="lt"]').length) return false;
  const location = result.headers.get('location');
  if (!location || ![301, 302, 303].includes(result.status)) {
    throw new ReviewOaError('login-submit-' + result.status, 'OA login unavailable');
  }
  const callback = new URL(location, loginUrl);
  const [ ticket, duplicate ] = callback.searchParams.getAll('ticket');
  callback.searchParams.delete('ticket');
  if (callback.href !== CAS_SERVICE) {
    throw new ReviewOaError('login-callback', 'Unexpected OA login redirect');
  }
  if (duplicate !== undefined || !/^ST-[\x21-\x7e]{1,1024}$/.test(ticket || '')) {
    throw new ReviewOaError('login-ticket', 'Unexpected OA login redirect');
  }

  // Redeem the one-time ticket at CAS without navigating to the legacy callback.
  const validationUrl = new URL('/serviceValidate', CAS_ORIGIN);
  validationUrl.searchParams.set('service', CAS_SERVICE);
  validationUrl.searchParams.set('ticket', ticket);
  const validation = await request(validationUrl, { headers: { Accept: 'application/xml, text/plain' } });
  if (!validation.ok) throw new ReviewOaError('validate-' + validation.status, 'OA ticket validation failed');
  const xml = load(await validation.text(), { xml: true });
  const response = xml.root().children('cas\\:serviceResponse');
  const outcome = response.children();
  const principal = outcome.filter('cas\\:authenticationSuccess').children('cas\\:user');
  const rejected = outcome.filter('cas\\:authenticationFailure').length === 1;
  if (rejected) throw new ReviewOaError('validate-rejected', 'OA ticket validation failed');
  if (response.length !== 1 || response.attr('xmlns:cas') !== CAS_NAMESPACE || outcome.length !== 1
    || principal.length !== 1 || principal.children().length) {
    throw new ReviewOaError('validate-response', 'OA ticket validation failed');
  }
  if (principal.text().trim().toLowerCase() !== username) {
    throw new ReviewOaError('validate-principal', 'OA ticket validation failed');
  }
  return true;
}

module.exports = { ReviewOaError, verifyReviewPassword };
