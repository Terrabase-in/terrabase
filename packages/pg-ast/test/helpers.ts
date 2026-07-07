import { parse } from 'libpg-query';
import type { Node } from 'libpg-query';

export async function firstStmtNode(sql: string): Promise<Node> {
  const result = await parse(sql);
  const raw = result.stmts?.[0];
  if (!raw?.stmt) throw new Error('expected a parsed statement');
  return raw.stmt;
}
