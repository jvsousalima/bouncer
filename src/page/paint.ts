import { tokenize } from '../luau/lexer.js';

const escape = (text: string) => text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

/** Luau as HTML. The parser's own lexer says what each word is; whatever it skips is a comment. */
export function paint(source: string): string {
  let html = '';
  let at = 0;
  const plain = (to: number) => {
    const text = source.slice(at, to);
    html += /\S/.test(text) ? `<i class="comment">${escape(text)}</i>` : text;
    at = to;
  };
  try {
    for (const token of tokenize(source).tokens) {
      if (token.kind === 'end') break;
      plain(token.start);
      const text = escape(source.slice(token.start, token.end));
      const kind = token.kind === 'interpolated' ? 'string' : token.kind;
      html += kind === 'keyword' || kind === 'string' || kind === 'number' ? `<i class="${kind}">${text}</i>` : text;
      at = token.end;
    }
    plain(source.length);
    return html;
  } catch {
    // Halfway through typing a string there is nothing sensible to colour.
    return escape(source);
  }
}
