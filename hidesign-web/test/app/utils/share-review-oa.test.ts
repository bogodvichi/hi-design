import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const adapter = readFileSync(new URL('../../../app/utils/share-review-oa.js', import.meta.url), 'utf8');
const { Response } = require('node-fetch');
const service = 'https://sso.hikvision.com.cn/domino/dominoLogin';
const login = new URL('https://sso.hikvision.com/login');
login.searchParams.set('service', service);
const form = `<form id="fm1" method="post" action="${login.pathname + login.search}">
  <input id="salt" value="test-salt">
  <input name="lt" value="test-token">
  <input value="test-flow" name="execution">
</form>`;
const ticket = 'ST-test-1-cas.example.test';
const callback = service + '?ticket=' + ticket;
const casResult = (username: string) =>
  `<cas:serviceResponse xmlns:cas="http://www.yale.edu/tp/cas">
    <cas:authenticationSuccess><cas:user>${username}</cas:user></cas:authenticationSuccess>
  </cas:serviceResponse>`;

function fixture(submit: () => Response, validate = () => new Response(casResult('Alice'))) {
  const requests: string[] = [];
  const module = { exports: {} as { verifyReviewPassword: (username: string, password: string) => Promise<boolean> } };
  runInNewContext(adapter, {
    module, Buffer, URL, URLSearchParams,
    require(id: string) {
      if (id === '../controller/api/himind_sso') {
        return { validateOASession() { throw new Error('Legacy OA identity API must not be used'); } };
      }
      if (id !== 'node-fetch') return require(id);
      return async (address: string, options: RequestInit) => {
        const url = new URL(address);
        const method = options.method || 'GET';
        requests.push(method + ' ' + url.pathname);
        assert.equal(options.redirect, 'manual');
        assert.equal(url.origin, login.origin);
        const headers = new Headers(options.headers);
        if (url.pathname === '/serviceValidate') {
          assert.equal(method, 'GET');
          assert.equal(url.searchParams.get('service'), service);
          assert.equal(url.searchParams.get('ticket'), ticket);
          assert.equal(headers.has('Cookie'), false);
          return validate();
        }
        assert.equal(url.href, login.href);
        if (method === 'GET') {
          assert.equal(headers.has('Cookie'), false);
          return new Response(form, { headers: { 'set-cookie': 'SESSION=test-session; Path=/; MaxAge=-1; Secure' } });
        }
        assert.equal(method, 'POST');
        assert.equal(headers.get('Cookie'), 'SESSION=test-session');
        const body = new URLSearchParams(String(options.body));
        assert.equal(body.get('username'), 'alice');
        assert.equal(body.get('lt'), 'test-token');
        assert.equal(body.get('execution'), 'test-flow');
        assert.equal(Buffer.from(body.get('password') || '', 'base64').length, 128);
        return submit();
      };
    },
  });
  return { requests, login: () => module.exports.verifyReviewPassword('alice', 'test-password') };
}

const redirect = (location: string) => new Response(null, { status: 302, headers: { Location: location } });

test('password login validates the service ticket directly with OA', async () => {
  const flow = fixture(() => redirect(callback));
  assert.equal(await flow.login(), true);
  assert.deepEqual(flow.requests, ['GET /login', 'POST /login', 'GET /serviceValidate']);
});

test('password login reports rejected credentials without validating a ticket', async () => {
  const flow = fixture(() => new Response(form));
  assert.equal(await flow.login(), false);
  assert.deepEqual(flow.requests, ['GET /login', 'POST /login']);
});

test('password login rejects a ticket redirect to a different service', async () => {
  const flow = fixture(() => redirect('https://example.test/?ticket=ST-test-1'));
  await assert.rejects(flow.login(), /Unexpected OA login redirect/);
  assert.deepEqual(flow.requests, ['GET /login', 'POST /login']);
});

test('password login does not authenticate a different CAS user or an unverified ticket', async () => {
  for (const body of [
    casResult('bob'),
    '<cas:serviceResponse xmlns:cas="http://www.yale.edu/tp/cas"><cas:authenticationFailure code="INVALID_TICKET"/></cas:serviceResponse>',
  ]) {
    const flow = fixture(() => redirect(callback), () => new Response(body));
    await assert.rejects(flow.login(), /OA ticket validation failed/);
  }
});
