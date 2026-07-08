import { useEffect, useState } from 'react';
import { api, type ActiveConnection, type DbEntry, type DiscoverResult } from '../lib/api';

interface Props {
  active: ActiveConnection | null;
  onConnected: (c: ActiveConnection) => void;
}

export function DatabasesView({ active, onConnected }: Props) {
  const [result, setResult] = useState<DiscoverResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function scan() {
    setScanning(true);
    setError(null);
    try {
      setResult(await api.discover());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  }

  useEffect(() => {
    void scan();
  }, []);

  async function connect(entry: DbEntry) {
    setConnectingId(entry.id);
    setError(null);
    const res = await api.connect(entry.id);
    setConnectingId(null);
    if (res.ok) onConnected(res.data);
    else setError(`${res.code}: ${res.message}`);
  }

  const projectCount = result?.projects.length ?? 0;
  const dbCount = result?.projects.reduce((n, p) => n + p.databases.length, 0) ?? 0;

  return (
    <div className="panel" style={{ maxWidth: 860, margin: '0 auto' }}>
      <div className="panel-head">
        <span className="label">
          Discovered databases {result ? `· ${dbCount} in ${projectCount} project(s)` : ''}
        </span>
        <button className="btn" disabled={scanning} onClick={() => void scan()}>
          {scanning ? 'Scanning…' : 'Rescan'}
        </button>
      </div>
      <div className="panel-body">
        {error ? <div className="status-line err">{error}</div> : null}

        {scanning && !result ? (
          <div className="empty">
            <div className="big">◍</div>
            <div className="head">Scanning your home folder…</div>
            <div>Reading .env and docker-compose files, probing local Postgres.</div>
          </div>
        ) : null}

        {result && dbCount === 0 && !scanning ? (
          <div className="empty">
            <div className="big">⛁</div>
            <div className="head">No databases found</div>
            <div>
              No Postgres connection strings in .env / docker-compose under ~, and nothing reachable on
              localhost:5432.
            </div>
          </div>
        ) : null}

        {result?.projects.map((proj) => (
          <div key={proj.path} style={{ marginBottom: 18 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                gap: 8,
                marginBottom: 8,
              }}
            >
              <span style={{ fontWeight: 650 }}>{proj.name}</span>
              <span className="rule" style={{ fontFamily: 'var(--mono)', fontSize: 11 }}>
                {proj.path}
              </span>
            </div>
            {proj.databases.map((db) => {
              const isActive = active?.id === db.id;
              return (
                <div key={db.id} className="diag" style={{ borderLeftColor: 'var(--border-strong)' }}>
                  <div className="diag-head">
                    <span className={`dot ${db.live ? 'on' : 'off'}`} />
                    <span className="title">{db.label}</span>
                    <span className={`chip ${db.source === 'server' ? 'info' : 'warn'}`}>
                      {db.source}
                    </span>
                    <span className="rule">
                      {db.user}@{db.host}:{db.port}
                    </span>
                  </div>
                  <div className="msg">
                    {db.remote ? 'remote · not probed' : db.live ? 'reachable' : 'offline'}
                    {db.file ? ` · ${db.file}` : ''}
                  </div>
                  <div style={{ marginTop: 10 }}>
                    {isActive ? (
                      <span className="verdict v-ok">
                        <span className="dot" />
                        connected
                      </span>
                    ) : (
                      <button
                        className="btn primary"
                        disabled={connectingId === db.id}
                        onClick={() => void connect(db)}
                      >
                        {connectingId === db.id ? 'Connecting…' : 'Connect'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ))}

        {result ? (
          <p className="note">
            Scanned {result.scanned.dirs} dirs / {result.scanned.files} config files in{' '}
            {result.scanned.elapsedMs} ms{result.scanned.truncated ? ' (truncated at budget)' : ''}.
            Servers probed:{' '}
            {result.servers
              .map((s) => `${s.host}:${s.port} ${s.reachable ? '●' : '○'}`)
              .join('  ')}
            . Passwords stay in the app's main process — never shown here.
          </p>
        ) : null}
      </div>
    </div>
  );
}
