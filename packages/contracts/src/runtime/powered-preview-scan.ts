import { Parser } from 'htmlparser2';

const wasmReference = /\.wasm\b/;
const runtimeSignal = /\b(?:SharedArrayBuffer|OffscreenCanvas)\b|\bnew\s+(?:Worker|SharedWorker)\s*\(|\bimportScripts\s*\(|\bWebAssembly\s*\.\s*(?:instantiateStreaming|compileStreaming)\b|\.wasm\b|getContext\s*\(\s*["'`]webgl2["'`]|\bnavigator\s*\.\s*gpu\b/;
const scriptType = /^(?:module|(?:application|text)\/(?:x-)?(?:java|ecma)script|text\/(?:babel|jsx|jscript|livescript|javascript1\.[0-5]))$/i;
const inertContainers = new Set(['iframe', 'noembed', 'noframes', 'noscript', 'template', 'xmp']);

/** Keep the HTML context across chunks so static text cannot become a runtime hint. */
export function createPoweredPreviewScanner() {
  let required = false;
  let inlineScript = false;
  let scriptTail = '';
  let inertDepth = 0;
  let plaintext = false;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (plaintext) return;
      if (name === 'plaintext') {
        plaintext = true;
        return;
      }
      const insideInertContainer = inertDepth > 0;
      if (inertContainers.has(name)) inertDepth++;
      if (insideInertContainer) return;

      if (name === 'script') {
        const type = attrs.type?.trim();
        if (type && !scriptType.test(type)) return;
        if (attrs.src === undefined) inlineScript = true;
        else if (wasmReference.test(attrs.src)) required = true;
      }
      if (name === 'link' && /(?:^|\s)(?:preload|modulepreload)(?:\s|$)/i.test(attrs.rel ?? '')
        && wasmReference.test(attrs.href ?? '')) required = true;
      for (const [attr, value] of Object.entries(attrs)) {
        if (/^(?:on[a-z]|@|v-on:)/.test(attr) && runtimeSignal.test(value)) required = true;
      }
      if (required) parser.pause();
    },
    ontext(text) {
      if (!inlineScript) return;
      const sample = scriptTail + text;
      // A trailing identifier might be incomplete until the next chunk or closing tag.
      if (runtimeSignal.test(sample + 'x')) {
        required = true;
        parser.pause();
      }
      scriptTail = sample.length > 512 ? 'x' + sample.slice(-512) : sample;
    },
    onclosetag(name) {
      if (inertContainers.has(name)) inertDepth = Math.max(0, inertDepth - 1);
      if (name === 'script' && inlineScript) {
        if (runtimeSignal.test(scriptTail)) {
          required = true;
          parser.pause();
        }
        inlineScript = false;
        scriptTail = '';
      }
    },
  });
  return {
    write(chunk: string): boolean {
      if (!required) parser.write(chunk);
      return required;
    },
    end(chunk = ''): boolean {
      if (!required) parser.end(chunk);
      return required;
    },
  };
}

export function htmlNeedsPoweredPreview(source: string | null | undefined): boolean {
  return !!source && createPoweredPreviewScanner().end(source);
}
