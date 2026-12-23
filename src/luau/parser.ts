import type { Expr, FunctionExpr, Span, Stmt, TableItem } from './ast.js';
import { LuauError, tokenize, type Token } from './lexer.js';
import { t } from '../language.js';

/** Left and right strength of each operator: a smaller right side makes it group to the right. */
const BINARY: Record<string, [number, number]> = {
  or: [1, 1], and: [2, 2],
  '<': [3, 3], '>': [3, 3], '<=': [3, 3], '>=': [3, 3], '~=': [3, 3], '==': [3, 3],
  '..': [5, 4], '+': [6, 6], '-': [6, 6],
  '*': [7, 7], '/': [7, 7], '//': [7, 7], '%': [7, 7],
  '^': [10, 9],
};
const UNARY_STRENGTH = 8;
const COMPOUND = new Set(['+=', '-=', '*=', '/=', '//=', '%=', '^=', '..=']);
/** Deeper than any code written by a person, and shallower than what overflows the stack. */
const MAX_DEPTH = 180;

class Parser {
  private at = 0;
  private depth = 0;

  constructor(private tokens: Token[]) {}

  program(): Stmt[] {
    const body = this.block();
    if (this.peek().kind !== 'end') this.unexpected();
    return body;
  }

  /** The expression inside `{ }` of an interpolated string. */
  whole(): Expr {
    const value = this.expression();
    if (this.peek().kind !== 'end') this.unexpected();
    return value;
  }

  private peek = (ahead = 0): Token => this.tokens[Math.min(this.at + ahead, this.tokens.length - 1)]!;

  private is(text: string, ahead = 0): boolean {
    const token = this.peek(ahead);
    return token.text === text && (token.kind === 'symbol' || token.kind === 'keyword');
  }

  private take(text: string): boolean {
    if (!this.is(text)) return false;
    this.at++;
    return true;
  }

  private unexpected(expected?: string): never {
    const token = this.peek();
    const found = token.kind === 'end' ? t('the end of the code', 'o fim do código') : `"${token.text}"`;
    throw new LuauError(expected ? t(`Expected ${expected}, found ${found}.`, `Esperava ${expected} e encontrei ${found}.`) : t(`Did not expect ${found} here.`, `Não esperava ${found} aqui.`), token.line);
  }

  private expect(text: string): Token {
    const token = this.peek();
    if (!this.take(text)) this.unexpected(`"${text}"`);
    return token;
  }

  private name(): string {
    const token = this.peek();
    if (token.kind !== 'name') this.unexpected(t('a name', 'um nome'));
    this.at++;
    return token.text;
  }

  /** From this token up to the last one consumed. */
  private span(from: Token | Span): Span {
    return { start: from.start, end: this.tokens[Math.max(0, this.at - 1)]!.end, line: from.line };
  }

  private nest<T>(read: () => T): T {
    if (++this.depth > MAX_DEPTH) throw new LuauError(t('This code is nested too deeply.', 'Este código tem blocos demais, um dentro do outro.'), this.peek().line);
    const result = read();
    this.depth--;
    return result;
  }

  private block(): Stmt[] {
    return this.nest(() => {
      const body: Stmt[] = [];
      for (;;) {
        while (this.take(';'));
        const token = this.peek();
        if (token.kind === 'end' || ['end', 'else', 'elseif', 'until'].some((word) => this.is(word))) return body;
        const statement = this.statement();
        if (statement) body.push(statement);
        if (statement?.kind === 'return') {
          while (this.take(';'));
          return body;
        }
      }
    });
  }

  private statement(): Stmt | null {
    const from = this.peek();
    while (this.take('@')) {
      if (this.take('[')) while (!this.take(']')) this.at++ < this.tokens.length || this.unexpected('"]"');
      else this.name();
    }
    if (this.take('if')) return this.ifStatement(from);
    if (this.take('local')) return this.local(from);
    if (this.take('return')) {
      const ends = this.peek().kind === 'end' || ['end', 'else', 'elseif', 'until', ';'].some((word) => this.is(word));
      const values = ends ? [] : this.expressions();
      return { kind: 'return', values, ...this.span(from) };
    }
    if (this.take('do')) {
      const body = this.block();
      this.expect('end');
      return { kind: 'do', body, ...this.span(from) };
    }
    if (this.take('while')) {
      const condition = this.expression();
      this.expect('do');
      const body = this.block();
      this.expect('end');
      return { kind: 'while', condition, body, ...this.span(from) };
    }
    if (this.take('repeat')) {
      const body = this.block();
      this.expect('until');
      return { kind: 'repeat', body, condition: this.expression(), ...this.span(from) };
    }
    if (this.take('for')) return this.forStatement(from);
    if (this.take('function')) return this.functionStatement(from);
    if (this.take('break')) return { kind: 'break', ...this.span(from) };

    if (from.kind === 'name') {
      const after = this.peek(1);
      const startsLine = after.kind === 'name' || after.kind === 'keyword' || after.kind === 'end' || this.is(';', 1);
      if (from.text === 'continue' && startsLine) {
        this.at++;
        return { kind: 'continue', ...this.span(from) };
      }
      if (from.text === 'export' && after.text === 'type') this.at++;
      if (this.peek().text === 'type' && (this.peek(1).kind === 'name' || this.is('function', 1))) {
        this.at++;
        this.typeStatement();
        return null;
      }
      if (from.text === 'const' && (after.kind === 'name' || after.text === 'function')) {
        this.at++;
        return this.local(from);
      }
    }

    const target = this.suffixed();
    if (COMPOUND.has(this.peek().text) && this.peek().kind === 'symbol') {
      const op = this.peek().text.slice(0, -1);
      this.at++;
      return { kind: 'compound', op, target: this.assignable(target), value: this.expression(), ...this.span(from) };
    }
    if (this.is('=') || this.is(',')) {
      const targets = [this.assignable(target)];
      while (this.take(',')) targets.push(this.assignable(this.suffixed()));
      this.expect('=');
      return { kind: 'assign', targets, values: this.expressions(), ...this.span(from) };
    }
    if (target.kind !== 'call') this.unexpected(t('a call or "="', 'uma chamada ou "="'));
    return { kind: 'expression', value: target, ...this.span(from) };
  }

  private assignable(target: Expr): Expr {
    if (target.kind !== 'name' && target.kind !== 'index') throw new LuauError(t('Cannot assign to this.', 'Não dá para atribuir um valor a isto.'), target.line);
    return target;
  }

  private local(from: Token): Stmt {
    if (this.take('function')) {
      const name = this.name();
      return { kind: 'function-local', name, value: this.functionBody(from, name, false), ...this.span(from) };
    }
    const names: string[] = [];
    do {
      names.push(this.name());
      // <const> and <close> from other versions of Lua.
      if (this.take('<')) (this.name(), this.expect('>'));
      if (this.take(':')) this.type();
    } while (this.take(','));
    const values = this.take('=') ? this.expressions() : [];
    return { kind: 'local', names, values, ...this.span(from) };
  }

  private ifStatement(from: Token): Stmt {
    const clauses: { condition: Expr; body: Stmt[] }[] = [];
    let otherwise: Stmt[] | null = null;
    do {
      const condition = this.expression();
      this.expect('then');
      clauses.push({ condition, body: this.block() });
    } while (this.take('elseif'));
    if (this.take('else')) otherwise = this.block();
    this.expect('end');
    return { kind: 'if', clauses, otherwise, ...this.span(from) };
  }

  private forStatement(from: Token): Stmt {
    const names: string[] = [];
    do {
      names.push(this.name());
      if (this.take(':')) this.type();
    } while (this.take(','));
    if (names.length === 1 && this.take('=')) {
      const start = this.expression();
      this.expect(',');
      const to = this.expression();
      const step = this.take(',') ? this.expression() : null;
      this.expect('do');
      const body = this.block();
      this.expect('end');
      return { kind: 'range', name: names[0]!, from: start, to, step, body, ...this.span(from) };
    }
    this.expect('in');
    const values = this.expressions();
    this.expect('do');
    const body = this.block();
    this.expect('end');
    return { kind: 'each', names, values, body, ...this.span(from) };
  }

  private functionStatement(from: Token): Stmt {
    const first = this.peek();
    let target: Expr = { kind: 'name', name: this.name(), ...this.span(first) };
    let isMethod = false;
    while (this.is('.') || this.is(':')) {
      isMethod = this.is(':');
      this.at++;
      const key = this.peek();
      const name = this.name();
      target = {
        kind: 'index', object: target, key: { kind: 'string', value: name, ...this.span(key) }, ...this.span(first),
      };
      if (isMethod) break;
    }
    const name = target.kind === 'index' && target.key.kind === 'string' ? target.key.value : first.text;
    const value = this.functionBody(from, name, isMethod);
    return { kind: 'assign', targets: [target], values: [value], ...this.span(from) };
  }

  private functionBody(from: Token, name: string, isMethod: boolean): FunctionExpr {
    if (this.is('<')) this.generics();
    this.expect('(');
    const params = isMethod ? ['self'] : [];
    let variadic = false;
    while (!this.is(')')) {
      if (this.take('...')) {
        variadic = true;
        if (this.take(':')) this.typeOrPack();
        break;
      }
      params.push(this.name());
      if (this.take(':')) this.type();
      if (!this.take(',')) break;
    }
    this.expect(')');
    if (this.take(':')) this.typeOrPack();
    const body = this.block();
    this.expect('end');
    return { kind: 'function', params, variadic, body, name, ...this.span(from) };
  }

  private expressions(): Expr[] {
    const list = [this.expression()];
    while (this.take(',')) list.push(this.expression());
    return list;
  }

  private expression(limit = 0): Expr {
    return this.nest(() => {
      const from = this.peek();
      let left: Expr;
      if (this.is('not') || this.is('-') || this.is('#')) {
        this.at++;
        left = { kind: 'unary', op: from.text, value: this.expression(UNARY_STRENGTH), ...this.span(from) };
      } else {
        left = this.simple();
      }
      for (;;) {
        const token = this.peek();
        const strength = token.kind === 'symbol' || token.kind === 'keyword' ? BINARY[token.text] : undefined;
        if (!strength || strength[0] <= limit) return left;
        this.at++;
        const right = this.expression(strength[1]);
        left = { kind: 'binary', op: token.text, left, right, ...this.span(from) };
      }
    });
  }

  private simple(): Expr {
    const token = this.peek();
    const value = this.unchecked();
    while (this.take('::')) this.type();
    return token.kind === 'end' ? this.unexpected() : value;
  }

  private unchecked(): Expr {
    const token = this.peek();
    const literal = <T extends object>(fields: T) => {
      this.at++;
      return { ...fields, ...this.span(token) };
    };
    if (token.kind === 'number') return literal({ kind: 'number' as const, value: token.value as number });
    // Text is only callable or indexable inside parentheses: "x"(y) are two statements.
    if (token.kind === 'string' || token.kind === 'interpolated') return this.primary();
    if (this.is('nil')) return literal({ kind: 'nil' as const });
    if (this.is('true') || this.is('false')) return literal({ kind: 'boolean' as const, value: token.text === 'true' });
    if (this.is('...')) return literal({ kind: 'vararg' as const });
    if (this.is('{')) return this.table();
    if (this.is('@')) {
      this.at++;
      this.name();
      return this.unchecked();
    }
    if (this.take('function')) return this.functionBody(token, '', false);
    if (this.take('if')) {
      const clauses: { condition: Expr; value: Expr }[] = [];
      do {
        const condition = this.expression();
        this.expect('then');
        clauses.push({ condition, value: this.expression() });
      } while (this.take('elseif'));
      this.expect('else');
      return { kind: 'choice', clauses, otherwise: this.expression(), ...this.span(token) };
    }
    return this.suffixed();
  }

  private table(): Expr {
    const from = this.expect('{');
    const items: TableItem[] = [];
    while (!this.is('}')) {
      if (this.take('[')) {
        const key = this.expression();
        this.expect(']');
        this.expect('=');
        items.push({ key, value: this.expression() });
      } else if (this.peek().kind === 'name' && this.is('=', 1)) {
        const token = this.peek();
        const value = this.name();
        const key: Expr = { kind: 'string', value, ...this.span(token) };
        this.at++;
        items.push({ key, value: this.expression() });
      } else {
        items.push({ key: null, value: this.expression() });
      }
      if (!this.take(',') && !this.take(';')) break;
    }
    this.expect('}');
    return { kind: 'table', items, ...this.span(from) };
  }

  private primary(): Expr {
    const token = this.peek();
    if (token.kind === 'name') {
      this.at++;
      return { kind: 'name', name: token.text, ...this.span(token) };
    }
    if (token.kind === 'string') {
      this.at++;
      return { kind: 'string', value: token.value as string, ...this.span(token) };
    }
    if (token.kind === 'interpolated') {
      this.at++;
      const parts = token.parts!.map((part) => (typeof part === 'string' ? part : new Parser(part).whole()));
      return { kind: 'interpolated', parts, ...this.span(token) };
    }
    if (this.take('(')) {
      const value = this.expression();
      this.expect(')');
      return { kind: 'group', value, ...this.span(token) };
    }
    return this.unexpected();
  }

  private suffixed(): Expr {
    const from = this.peek();
    let value = this.primary();
    for (;;) {
      const token = this.peek();
      if (this.take('.')) {
        const key = this.peek();
        const name = this.name();
        value = { kind: 'index', object: value, key: { kind: 'string', value: name, ...this.span(key) }, ...this.span(from) };
      } else if (this.take('[')) {
        const key = this.expression();
        this.expect(']');
        value = { kind: 'index', object: value, key, ...this.span(from) };
      } else if (this.instantiates()) {
        // f<<number>>(x): the types are dropped, the call goes on.
      } else if (this.take(':')) {
        const method = this.name();
        this.instantiates();
        value = { kind: 'call', callee: value, method, args: this.arguments(), ...this.span(from) };
      } else if (this.is('(') || this.is('{') || token.kind === 'string' || token.kind === 'interpolated') {
        value = { kind: 'call', callee: value, method: null, args: this.arguments(), ...this.span(from) };
      } else return value;
    }
  }

  /** Skips the types in f<<number>>(x). */
  private instantiates(): boolean {
    if (!this.is('<') || !this.is('<', 1) || this.peek(1).start !== this.peek().end) return false;
    this.at += 2;
    while (!this.is('>')) {
      this.typeOrPack();
      if (!this.take(',')) break;
    }
    this.expect('>');
    this.expect('>');
    return true;
  }

  private arguments(): Expr[] {
    const token = this.peek();
    if (token.kind === 'string' || token.kind === 'interpolated') return [this.primary()];
    if (this.is('{')) return [this.table()];
    this.expect('(');
    const args = this.is(')') ? [] : this.expressions();
    this.expect(')');
    return args;
  }

  // Types. Nothing is kept: only the place where they end matters.

  private typeStatement(): void {
    if (this.take('function')) {
      const from = this.peek();
      this.functionBody(from, this.name(), false);
      return;
    }
    this.name();
    if (this.is('<')) this.generics();
    if (this.is('>=')) this.splitGreaterEqual();
    this.expect('=');
    this.type();
  }

  /** "type A<T>= B" arrives with ">=" as a single token. */
  private splitGreaterEqual(): void {
    const token = this.peek();
    this.tokens = [
      ...this.tokens.slice(0, this.at),
      { ...token, text: '>', end: token.start + 1 },
      { ...token, text: '=', start: token.start + 1 },
      ...this.tokens.slice(this.at + 1),
    ];
  }

  private closeAngle(): void {
    if (this.is('>=')) this.splitGreaterEqual();
    this.expect('>');
  }

  private generics(): void {
    this.expect('<');
    while (!this.is('>') && !this.is('>=')) {
      this.name();
      this.take('...');
      if (this.take('=')) this.typeOrPack();
      if (!this.take(',')) break;
    }
    this.closeAngle();
  }

  private typeOrPack(): void {
    this.take('...');
    this.type();
  }

  private type(): void {
    this.nest(() => {
      this.take('|') || this.take('&');
      for (;;) {
        this.simpleType();
        while (this.take('?'));
        if (this.take('...')) return;
        if (!this.take('|') && !this.take('&')) return;
      }
    });
  }

  private simpleType(): void {
    const token = this.peek();
    if (token.kind === 'string' || this.is('nil') || this.is('true') || this.is('false')) {
      this.at++;
      return;
    }
    if (this.take('{')) {
      while (!this.is('}')) {
        if ((token.text === 'read' || this.peek().text === 'read' || this.peek().text === 'write') &&
          (this.peek(1).kind === 'name' || this.is('[', 1))) this.at++;
        if (this.take('[')) {
          this.type();
          this.expect(']');
          this.expect(':');
        } else if (this.peek().kind === 'name' && this.is(':', 1)) this.at += 2;
        this.type();
        if (!this.take(',') && !this.take(';')) break;
      }
      this.expect('}');
      return;
    }
    if (this.is('<')) this.generics();
    if (this.take('(')) {
      while (!this.is(')')) {
        if (this.peek().kind === 'name' && this.is(':', 1)) this.at += 2;
        this.typeOrPack();
        if (!this.take(',')) break;
      }
      this.expect(')');
      if (this.take('->')) this.typeOrPack();
      return;
    }
    const name = this.name();
    if (name === 'typeof' && this.take('(')) {
      this.expression();
      this.expect(')');
      return;
    }
    while (this.take('.')) this.name();
    if (this.take('<')) {
      while (!this.is('>') && !this.is('>=')) {
        this.typeOrPack();
        if (!this.take(',')) break;
      }
      this.closeAngle();
    }
  }
}

/** Reads a whole script. Throws a LuauError with the line when it is not valid. */
export function parse(source: string): Stmt[] {
  return new Parser(tokenize(source).tokens).program();
}
