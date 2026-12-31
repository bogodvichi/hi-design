import { describe, expect, it, vi } from 'vitest';
import {
  detectMultiViewHtmlWithCli,
  parseMultiViewCliAnswer,
} from '../../src/artifacts/html-multi-view-cli.js';

const SHELL = '<html><body><div id="app"></div></body></html>';

describe('HTML multi-view CLI detection', () => {
  it('parses strict and fenced JSON answers only', () => {
    expect(parseMultiViewCliAnswer('{"multiView":true}')).toBe(true);
    expect(parseMultiViewCliAnswer(' \n{"multiView":false}\n ')).toBe(false);
    expect(parseMultiViewCliAnswer('```json\n{"multiView":true}\n```')).toBe(true);
    expect(parseMultiViewCliAnswer('Result: {"multiView":false}')).toBe(false);
    expect(parseMultiViewCliAnswer('{"multiView":"yes"}')).toBeNull();
    expect(parseMultiViewCliAnswer('{"answer":true}')).toBeNull();
    expect(parseMultiViewCliAnswer('This page has navigation.')).toBeNull();
    expect(parseMultiViewCliAnswer('')).toBeNull();
  });

  it('returns the parsed verdict from the configured runner', async () => {
    const source = { html: SHELL, scripts: ['const routes = {};'] };
    await expect(detectMultiViewHtmlWithCli(source, {
      dataDir: '/unused',
      runner: async () => '{"multiView":true}',
    })).resolves.toBe(true);
    await expect(detectMultiViewHtmlWithCli(source, {
      dataDir: '/unused',
      runner: async () => '{"multiView":false}',
    })).resolves.toBe(false);
  });

  it('fails open on an unusable answer or a failing CLI', async () => {
    const source = { html: SHELL, scripts: [] };
    await expect(detectMultiViewHtmlWithCli(source, {
      dataDir: '/unused',
      runner: async () => 'not json',
    })).resolves.toBe(false);
    await expect(detectMultiViewHtmlWithCli(source, {
      dataDir: '/unused',
      runner: async () => { throw new Error('cli crashed'); },
    })).resolves.toBe(false);
  });

  it('never calls the runner for an empty or cancelled page', async () => {
    const runner = vi.fn(async () => '{"multiView":true}');
    await expect(detectMultiViewHtmlWithCli(
      { html: '', scripts: [] },
      { dataDir: '/unused', runner },
    )).resolves.toBe(false);
    const controller = new AbortController();
    controller.abort();
    await expect(detectMultiViewHtmlWithCli({ html: '<html></html>', scripts: [] }, {
      dataDir: '/unused',
      runner,
      signal: controller.signal,
    })).resolves.toBe(false);
    expect(runner).not.toHaveBeenCalled();
  });

  it('hands the page, its scripts and the abort signal to the runner', async () => {
    const controller = new AbortController();
    const scripts = ['const pages = { home: 1, settings: 2 };'];
    const runner = vi.fn(async (input: { html: string; scripts: readonly string[]; signal?: AbortSignal }) => {
      expect(input.html).toBe('<html><body>shell</body></html>');
      expect(input.scripts).toEqual(scripts);
      expect(input.signal).toBe(controller.signal);
      return '{"multiView":true}';
    });
    await expect(detectMultiViewHtmlWithCli({ html: '<html><body>shell</body></html>', scripts }, {
      dataDir: '/unused',
      runner,
      signal: controller.signal,
    })).resolves.toBe(true);
    expect(runner).toHaveBeenCalledTimes(1);
  });
});
