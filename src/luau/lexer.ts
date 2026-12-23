import { t } from '../language.js';

export type TokenKind = 'name' | 'keyword' | 'number' | 'string' | 'interpolated' | 'symbol' | 'end';

export interface Token {
  kind: TokenKind;
  text: string;
  start: number;
  end: number;
  line: number;
  /** Decoded value of a string or number. */
  value?: string | number;
  /** Pieces of `text {expression} text`. */
  parts?: (string | Token[])[];
}

export class LuauError extends Error {
  constructor(message: string, readonly line: number) {
    super(message);
  }
}

const KEYWORDS = new Set([
  'and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'if', 'in', 'local',
  'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while',
]);

/** Longest first, so "..=" is not read as "..". */
const SYMBOLS = [
  '...', '..=', '//=', '==', '~=', '<=', '>=', '->', '::', '..', '+=', '-=', '*=', '/=', '%=', '^=', '//',
  '+', '-', '*', '/', '%', '^', '#', '<', '>', '=', '(', ')', '{', '}', '[', ']', ';', ':', ',', '.', '|', '&', '?', '@',
];

const ESCAPES: Record<string, string> = {
  n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', '\n': '\n',
};

export interface Comment {
  start: number;
  end: number;
}

class Lexer {
  private at = 0;
  private line = 1;
  comments: Comment[] = [];

  constructor(private source: string) {
    if (source.startsWith('#!')) this.skipLine();
  }

  /** Reads tokens up to the end, or up to the "}" that closes an interpolated expression. */
  read(nested: boolean): Token[] {
    const tokens: Token[] = [];
    let depth = 0;
    for (;;) {
      const token = this.next();
      if (nested && token.kind === 'end') throw new LuauError(t('This string is never closed.', 'Este texto entre aspas nunca é fechado.'), token.line);
      if (nested && token.text === '}' && token.kind === 'symbol' && depth-- === 0) {
        tokens.push({ kind: 'end', text: '', start: token.start, end: token.start, line: token.line });
        return tokens;
      }
      if (token.kind === 'symbol' && token.text === '{') depth++;
      tokens.push(token);
      if (token.kind === 'end') return tokens;
    }
  }

  private skipLine(): void {
    while (this.at < this.source.length && this.source[this.at] !== '\n') this.at++;
  }

  /** Text of [[...]] or [=[...]=] starting here, or null when it is not one. */
  private longBracket(): string | null {
    const open = /\[(=*)\[/y;
    open.lastIndex = this.at;
    const match = open.exec(this.source);
    if (!match) return null;
    const close = `]${match[1]}]`;
    const from = this.at + match[0].length;
    const to = this.source.indexOf(close, from);
    if (to === -1) throw new LuauError(t('This text or comment is never closed.', 'Este texto ou comentário nunca é fechado.'), this.line);
    const text = this.source.slice(from, to);
    this.line += text.split('\n').length - 1;
    this.at = to + close.length;
    return text.replace(/^\r?\n/, '');
  }

  private skipSpace(): void {
    for (;;) {
      const char = this.source[this.at];
      if (char === '\n') {
        this.line++;
        this.at++;
      } else if (char !== undefined && /\s/.test(char)) {
        this.at++;
      } else if (this.source.startsWith('--', this.at)) {
        const start = this.at;
        this.at += 2;
        if (this.longBracket() === null) this.skipLine();
        this.comments.push({ start, end: this.at });
      } else return;
    }
  }

  private next(): Token {
    this.skipSpace();
    const { source, line } = this;
    const start = this.at;
    const token = (kind: TokenKind, extra: Partial<Token> = {}): Token => ({
      kind, text: source.slice(start, this.at), start, end: this.at, line, ...extra,
    });
    const char = source[start];
    if (char === undefined) return token('end');

    if (/[A-Za-z_]/.test(char)) {
      while (/\w/.test(source[this.at] ?? '')) this.at++;
      return token(KEYWORDS.has(source.slice(start, this.at)) ? 'keyword' : 'name');
    }
    if (/\d/.test(char) || (char === '.' && /\d/.test(source[start + 1] ?? ''))) {
      const pattern = /0[xX][\da-fA-F_]+|0[bB][01_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?[\d_]+)?/y;
      pattern.lastIndex = start;
      this.at += pattern.exec(source)![0].length;
      const text = source.slice(start, this.at).replaceAll('_', '');
      return token('number', { value: Number(text) });
    }
    if (char === '"' || char === "'") {
      this.at++;
      const value = this.quoted(char, line);
      this.at++;
      return token('string', { value });
    }
    if (char === '`') return this.interpolated(token);
    if (char === '[') {
      const value = this.longBracket();
      if (value !== null) return token('string', { value });
    }
    const symbol = SYMBOLS.find((text) => source.startsWith(text, start));
    if (!symbol) throw new LuauError(`${t('Unexpected character', 'Caractere inesperado')}: ${char}`, line);
    this.at += symbol.length;
    return token('symbol');
  }

  /** Reads up to the closing quote, or up to "{" inside backticks, without consuming it. */
  private quoted(quote: string, line: number): string {
    let value = '';
    for (;;) {
      const char = this.source[this.at];
      if (char === undefined || (char === '\n' && quote !== '`')) {
        throw new LuauError(t('This string is never closed.', 'Este texto entre aspas nunca é fechado.'), line);
      }
      if (char === quote || (quote === '`' && char === '{')) return value;
      this.at++;
      if (char === '\n') this.line++;
      if (char !== '\\') {
        value += char;
        continue;
      }
      const escape = /x([\da-fA-F]{2})|u\{([\da-fA-F]+)\}|(\d{1,3})|z\s*|\r?\n|[^]/y;
      escape.lastIndex = this.at;
      const match = escape.exec(this.source);
      if (!match) throw new LuauError(t('This string is never closed.', 'Este texto entre aspas nunca é fechado.'), line);
      this.at += match[0].length;
      this.line += match[0].split('\n').length - 1;
      if (match[1]) value += String.fromCharCode(parseInt(match[1], 16));
      else if (match[2]) value += String.fromCodePoint(Math.min(0x10ffff, parseInt(match[2], 16)));
      else if (match[3]) value += String.fromCharCode(Number(match[3]));
      else if (match[0][0] !== 'z') value += ESCAPES[match[0].replace('\r', '')] ?? match[0];
    }
  }

  private interpolated(token: (kind: TokenKind, extra: Partial<Token>) => Token): Token {
    const { line } = this;
    const parts: (string | Token[])[] = [];
    this.at++;
    for (;;) {
      parts.push(this.quoted('`', line));
      if (this.source[this.at++] === '`') return token('interpolated', { parts });
      parts.push(this.read(true));
    }
  }
}

export function tokenize(source: string): { tokens: Token[]; comments: Comment[] } {
  const lexer = new Lexer(source);
  const tokens = lexer.read(false);
  return { tokens, comments: lexer.comments };
}
