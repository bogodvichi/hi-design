import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { readOverviewReviewExternal } from '../../../../app/utils/workspace-overview-review-external.ts';

test('keeps downloading while bytes arrive and aborts on inactivity or the archive deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('Timed out')), ms);
    return controller.signal;
  });
  t.mock.method(dns, 'lookup', async () => ({ address: '8.8.8.8', family: 4 }));
  let body: PassThrough;
  t.mock.method(https, 'request', ({ signal }: { signal: AbortSignal }, respond: (stream: PassThrough) => void) =>
    Object.assign(new EventEmitter(), {
      end() {
        const stream = Object.assign(new PassThrough(), { statusCode: 200, headers: {} });
        body = stream;
        signal.addEventListener('abort', () => stream.destroy(new Error('aborted')), { once: true });
        respond(stream);
      },
    }));
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.reset();
    syncBuiltinESMExports();
  });

  const url = new URL('https://fonts.example.test/main.woff2');
  const archive = new AbortController();
  const downloaded = readOverviewReviewExternal(url, archive.signal);
  void downloaded.catch(() => {});
  await setImmediate(); // Let the real stream iterator turn each chunk into download progress.
  t.mock.timers.tick(14_000);
  body!.write('font ');
  await setImmediate();
  t.mock.timers.tick(14_000);
  body!.end('bytes');
  assert.equal((await downloaded).bytes.toString(), 'font bytes');

  const stalled = assert.rejects(readOverviewReviewExternal(url, archive.signal), { name: 'TimeoutError' });
  await setImmediate();
  t.mock.timers.tick(15_000);
  await stalled;

  const aborted = assert.rejects(readOverviewReviewExternal(url, archive.signal), /Archive deadline/);
  await setImmediate();
  archive.abort(new Error('Archive deadline'));
  await aborted;
});
