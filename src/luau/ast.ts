/** Where a piece of code is: offsets in the source, and the line it starts on. */
export interface Span {
  start: number;
  end: number;
  line: number;
}

export interface FunctionExpr extends Span {
  kind: 'function';
  /** Includes "self" when declared with a colon. */
  params: string[];
  variadic: boolean;
  body: Stmt[];
  name: string;
}

export interface TableItem {
  key: Expr | null;
  value: Expr;
}

export type CallExpr = Span & { kind: 'call'; callee: Expr; method: string | null; args: Expr[] };
export type IndexExpr = Span & { kind: 'index'; object: Expr; key: Expr };

/** Types are read and thrown away: Luau does not check them while the game runs. */
export type Expr =
  | (Span & { kind: 'nil' | 'vararg' })
  | (Span & { kind: 'boolean'; value: boolean })
  | (Span & { kind: 'number'; value: number })
  | (Span & { kind: 'string'; value: string })
  | (Span & { kind: 'interpolated'; parts: (string | Expr)[] })
  | (Span & { kind: 'name'; name: string })
  | IndexExpr
  | CallExpr
  | FunctionExpr
  | (Span & { kind: 'unary'; op: string; value: Expr })
  | (Span & { kind: 'binary'; op: string; left: Expr; right: Expr })
  | (Span & { kind: 'choice'; clauses: { condition: Expr; value: Expr }[]; otherwise: Expr })
  | (Span & { kind: 'table'; items: TableItem[] })
  | (Span & { kind: 'group'; value: Expr });

export type Stmt =
  | (Span & { kind: 'local'; names: string[]; values: Expr[] })
  | (Span & { kind: 'assign'; targets: Expr[]; values: Expr[] })
  | (Span & { kind: 'compound'; op: string; target: Expr; value: Expr })
  | (Span & { kind: 'expression'; value: Expr })
  | (Span & { kind: 'do'; body: Stmt[] })
  | (Span & { kind: 'while'; condition: Expr; body: Stmt[] })
  | (Span & { kind: 'repeat'; condition: Expr; body: Stmt[] })
  | (Span & { kind: 'if'; clauses: { condition: Expr; body: Stmt[] }[]; otherwise: Stmt[] | null })
  | (Span & { kind: 'range'; name: string; from: Expr; to: Expr; step: Expr | null; body: Stmt[] })
  | (Span & { kind: 'each'; names: string[]; values: Expr[]; body: Stmt[] })
  | (Span & { kind: 'function-local'; name: string; value: FunctionExpr })
  | (Span & { kind: 'return'; values: Expr[] })
  | (Span & { kind: 'break' | 'continue' });
