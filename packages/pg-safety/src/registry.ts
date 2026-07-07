import type { Rule } from './context.js';
import { destructiveRules } from './rules/destructive.js';
import { lockingRules } from './rules/locking.js';
import { rewriteRules } from './rules/rewrite.js';

/** Table-driven registry: every rule, run against every statement by `analyze`. */
export const RULES: Rule[] = [...destructiveRules, ...lockingRules, ...rewriteRules];
