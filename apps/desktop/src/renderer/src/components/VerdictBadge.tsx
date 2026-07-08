import type { Verdict } from '../lib/api';

/** The aggregate verdict pill — the app's primary safety signal. */
export function VerdictBadge({ verdict }: { verdict: Verdict }) {
  return (
    <span className={`verdict v-${verdict}`}>
      <span className="dot" />
      {verdict}
    </span>
  );
}
