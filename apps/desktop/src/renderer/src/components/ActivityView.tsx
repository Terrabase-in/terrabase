import { useEffect, useState } from 'react';
import { api, type ActivityRecord } from '../lib/api';

const VERDICT_COLOR: Record<string, string> = {
  ok: '#10b981',
  info: '#0ea5e9',
  warn: '#f59e0b',
  block: '#f43f5e',
};

interface Group {
  path: string;
  name: string;
  records: ActivityRecord[];
}

function groupByProject(records: ActivityRecord[]): Group[] {
  const map = new Map<string, Group>();
  for (const r of records) {
    let g = map.get(r.project.path);
    if (!g) {
      g = { path: r.project.path, name: r.project.name, records: [] };
      map.set(r.project.path, g);
    }
    g.records.push(r);
  }
  return [...map.values()];
}

export function ActivityView() {
  const [records, setRecords] = useState<ActivityRecord[]>([]);
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    try {
      setRecords(await api.listActivity());
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const groups = groupByProject(records);

  return (
    <div className="panel" style={{ maxWidth: 860, margin: '0 auto' }}>
      <div className="panel-head">
        <span className="label">
          Intelligence activity {records.length ? `· ${records.length} record(s)` : ''}
        </span>
        <button className="btn" disabled={loading} onClick={() => void load()}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
      <div className="panel-body">
        {groups.length === 0 ? (
          <div className="empty">
            No activity yet. Run a migration via Claude Code or the Propose screen.
          </div>
        ) : null}
        {groups.map((g) => (
          <div key={g.path} style={{ marginBottom: 18 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
              <span style={{ fontWeight: 650 }}>{g.name}</span>
              <span className="rule" style={{ fontFamily: 'var(--mono)', fontSize: 11 }}>
                {g.path}
              </span>
            </div>
            {g.records.map((r) => (
              <div key={r.id} className="diag" style={{ borderLeftColor: 'var(--border-strong)' }}>
                <div className="diag-head">
                  <span
                    className="chip"
                    style={{ background: VERDICT_COLOR[r.verdict] ?? '#64748b', color: '#0b0e12' }}
                  >
                    {r.verdict}
                  </span>
                  <span className="title">{r.tool}</span>
                  <span className="rule">{r.status}</span>
                  <span className="rule" style={{ marginLeft: 'auto' }}>
                    {r.ts}
                  </span>
                </div>
                <div className="msg">{r.summary}</div>
                {r.bestPractices.length > 0 ? (
                  <ul style={{ margin: '6px 0 0 16px', padding: 0, fontSize: 12 }}>
                    {r.bestPractices.map((b, i) => (
                      <li key={i}>{b}</li>
                    ))}
                  </ul>
                ) : null}
                <pre
                  className="sql"
                  style={{ marginTop: 8, maxHeight: 120, overflow: 'auto', whiteSpace: 'pre-wrap' }}
                >
                  {r.changes.sql}
                </pre>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
