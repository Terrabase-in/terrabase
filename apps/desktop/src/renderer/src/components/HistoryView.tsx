import { useEffect, useState } from 'react';
import { api, type LedgerEntry } from '../lib/api';

export function HistoryView() {
  const [rows, setRows] = useState<LedgerEntry[] | null>(null);
  const [message, setMessage] = useState<string>('Loading…');

  useEffect(() => {
    let alive = true;
    void api.listLedger().then((res) => {
      if (!alive) return;
      if (res.ok) {
        setRows(res.data);
        setMessage(res.data.length === 0 ? 'No migrations recorded yet.' : '');
      } else {
        setRows(null);
        setMessage(
          res.code === 'NO_DATABASE'
            ? 'Connect a database in Settings to see applied-migration history.'
            : res.message,
        );
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  if (!rows || rows.length === 0) {
    return (
      <div className="empty">
        <div className="big">▤</div>
        <div className="head">Audit ledger</div>
        <div>{message}</div>
      </div>
    );
  }

  return (
    <div className="panel">
      <div className="panel-head">
        <span className="label">Audit ledger · {rows.length} recent</span>
      </div>
      <div className="panel-body">
        <table className="grid">
          <thead>
            <tr>
              <th>ID</th>
              <th>Verdict</th>
              <th>Status</th>
              <th>Checksum</th>
              <th>Applied</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="mono">{r.id.slice(0, 8)}</td>
                <td>
                  <span className={`chip ${r.verdict === 'ok' ? 'info' : r.verdict}`}>
                    {r.verdict}
                  </span>
                </td>
                <td>{r.status}</td>
                <td className="mono">{r.checksum.slice(0, 12)}</td>
                <td>{r.appliedAt ? new Date(r.appliedAt).toLocaleString() : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
