import type { SafetyReport } from '../lib/api';
import { VerdictBadge } from './VerdictBadge';

interface Props {
  report: SafetyReport | null;
  error: string | null;
  loading: boolean;
}

/** Renders a SafetyReport: verdict, summary, and per-statement diagnostics. */
export function SafetyReportView({ report, error, loading }: Props) {
  if (loading) {
    return (
      <div className="empty">
        <div className="big">◍</div>
        <div className="head">Analyzing…</div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="empty">
        <div className="big">⚠</div>
        <div className="head">Could not parse SQL</div>
        <div>{error}</div>
      </div>
    );
  }
  if (!report) {
    return (
      <div className="empty">
        <div className="big">◇</div>
        <div className="head">No analysis yet</div>
        <div>Write a migration and press Analyze.</div>
      </div>
    );
  }

  const findings = report.diagnostics.length;
  return (
    <>
      <div className="report-summary">
        <VerdictBadge verdict={report.verdict} />
        <span className="count">
          {report.statementCount} statement{report.statementCount === 1 ? '' : 's'} · {findings}{' '}
          finding{findings === 1 ? '' : 's'}
        </span>
      </div>

      {findings === 0 ? (
        <div className="empty">
          <div className="big" style={{ color: 'var(--ok)' }}>
            ✓
          </div>
          <div className="head">No safety issues found</div>
          <div>The deterministic rule engine flagged nothing.</div>
        </div>
      ) : (
        report.diagnostics.map((d, i) => (
          <div key={`${d.ruleId}-${i}`} className={`diag ${d.severity}`}>
            <div className="diag-head">
              <span className={`chip ${d.severity}`}>{d.severity}</span>
              <span className="title">{d.title}</span>
              <span className="rule">{d.ruleId}</span>
            </div>
            <div className="msg">{d.message}</div>
            <div className="stmt">statement #{d.statementIndex}</div>
            {d.suggestion ? (
              <div className="suggestion">
                <b>Safe rewrite:</b> {d.suggestion}
              </div>
            ) : null}
          </div>
        ))
      )}
    </>
  );
}
