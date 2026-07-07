import type { Rule } from './context.js';
import { destructiveRules } from './rules/destructive.js';

/** Table-driven registry: every rule, run against every statement by `analyze`. */
export const RULES: Rule[] = [...destructiveRules];
