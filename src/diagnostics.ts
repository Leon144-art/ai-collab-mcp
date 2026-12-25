import { stripVTControlCharacters } from 'node:util';

const hidden = '[已隐藏]';

// For CLI diagnostics and recorded tool fields only. Never rewrite successful answers or prompts.
export function redactText(text: string) {
  return stripVTControlCharacters(text)
    .replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*/g, hidden)
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1' + hidden + '@')
    .replace(/((?:^|[^\w]|_)(?:authorization|cookie|set-cookie|x-api-key|password|passphrase|(?:access[_-]?|refresh[_-]?|id[_-]?|auth[_-]?|oauth[_-]?)?token|api[_-]?key|secret(?:[_-]?access[_-]?key)?|private[_-]?key)["']?[ \t]*[:=][ \t]*)[^\r\n]+/gi, '$1' + hidden)
    .replace(/(--(?:api-key|token|password|auth-token|secret)[ \t]+)[^\r\n]+/gi, '$1' + hidden)
    .replace(/\b(?:bearer\s+[\w.+/=-]+|sk-[\w-]{12,}|gh[pousr]_[\w-]{20,}|github_pat_[\w-]{20,}|AIza[\w-]{32,})/gi, hidden);
}

export const diagnosticLimit = 6000;
export function diagnostic(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  // Keep the start until redaction so a long value cannot lose its identifying header.
  return redactText(text.slice(0, diagnosticLimit * 2)).slice(-diagnosticLimit);
}
