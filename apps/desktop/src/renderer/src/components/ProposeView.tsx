import { useState } from 'react';
import { api, type Proposal, type SafetyReport } from '../lib/api';
import { SafetyReportView } from './SafetyReportView';

const SAMPLE = `-- Edit me, then Analyze. This sample trips a block + a warn.
DROP TABLE users;
ALTER TABLE orders ADD COLUMN email text UNIQUE;`;

const PG_VERSIONS = [17, 16, 15, 14, 13, 12, 11];

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export function ProposeView({ pgDefault }: { pgDefault: number }) {
  const [sql, setSql] = useState(SAMPLE);
  const [pgVersion, setPgVersion] = useState(pgDefault);
  const [inTransaction, setInTransaction] = useState(true);
  const [report, setReport] = useState<SafetyReport | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [intent, setIntent] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [draftMsg, setDraftMsg] = useState<string | null>(null);

  async function run(mint: boolean) {
    setLoading(true);
    setError(null);
    setProposal(null);
    try {
      if (mint) {
        const p = await api.propose(sql, { pgVersion, inTransaction });
        setReport(p.report);
        setProposal(p);
      } else {
        setReport(await api.analyze(sql, { pgVersion, inTransaction }));
      }
    } catch (err) {
      setReport(null);
      setError(messageOf(err));
    } finally {
      setLoading(false);
    }
  }

  async function draft() {
    if (intent.trim() === '') return;
    setDrafting(true);
    setDraftMsg(null);
    try {
      const d = await api.draft(intent, pgVersion);
      setSql(d.sql);
      setDraftMsg(d.rationale ?? 'Draft inserted below — review, then Analyze.');
    } catch {
      setDraftMsg('AI unavailable (Ollama offline). Write SQL directly below.');
    } finally {
      setDrafting(false);
    }
  }

  return (
    <div className="split">
      <div className="panel">
        <div className="panel-head">
          <span className="label">Describe change in English</span>
        </div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
          <input
            className="sql"
            style={{ height: 'auto', flex: 1, padding: '8px 10px' }}
            value={intent}
            placeholder="add an index on orders.user_id"
            onChange={(e) => setIntent(e.target.value)}
          />
          <button className="btn" disabled={drafting || intent.trim() === ''} onClick={() => void draft()}>
            {drafting ? 'Drafting…' : 'Draft SQL →'}
          </button>
        </div>
        {draftMsg ? (
          <div className="note" style={{ marginBottom: 8 }}>
            {draftMsg}
          </div>
        ) : null}
        <div className="panel-head">
          <span className="label">Migration SQL</span>
          <button className="btn ghost" onClick={() => setSql('')}>
            Clear
          </button>
        </div>
        <textarea
          className="sql"
          value={sql}
          spellCheck={false}
          placeholder="ALTER TABLE …"
          onChange={(e) => setSql(e.target.value)}
        />
        <div className="controls">
          <label className="field">
            PG
            <select value={pgVersion} onChange={(e) => setPgVersion(Number(e.target.value))}>
              {PG_VERSIONS.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="check field">
            <input
              type="checkbox"
              checked={inTransaction}
              onChange={(e) => setInTransaction(e.target.checked)}
            />
            in transaction
          </label>
          <button
            className="btn ml-auto"
            disabled={loading || sql.trim() === ''}
            onClick={() => void run(true)}
          >
            Propose
          </button>
          <button
            className="btn primary"
            disabled={loading || sql.trim() === ''}
            onClick={() => void run(false)}
          >
            Analyze
          </button>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <span className="label">Safety report</span>
        </div>
        <div className="panel-body">
          {proposal ? (
            <div className="suggestion" style={{ marginBottom: 14 }}>
              <b>Proposal minted.</b> id <code>{proposal.proposalId.slice(0, 8)}…</code> · approval
              token issued · checksum <code>{proposal.checksum.slice(0, 12)}…</code>
            </div>
          ) : null}
          <SafetyReportView report={report} error={error} loading={loading} />
        </div>
      </div>
    </div>
  );
}
