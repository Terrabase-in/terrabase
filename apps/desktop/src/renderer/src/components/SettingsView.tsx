import { useState } from 'react';
import { api, type ActiveConnection, type ConfigView } from '../lib/api';

export function SettingsView({
  config,
  active,
}: {
  config: ConfigView | null;
  active: ActiveConnection | null;
}) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function test() {
    setTesting(true);
    setResult(null);
    const res = await api.testConnection();
    setResult(
      res.ok
        ? { ok: true, text: `Connected · ${res.data.version}` }
        : { ok: false, text: `${res.code}: ${res.message}` },
    );
    setTesting(false);
  }

  return (
    <div className="settings-card">
      <div className="kv">
        <div className="k">Active connection</div>
        <div className="val">
          {active ? `${active.database} @ ${active.host}:${active.port}` : 'none — pick one in Databases'}
        </div>
        <div className="k">Env database</div>
        <div className="val">{config?.databaseUrl ?? 'not configured'}</div>
        <div className="k">Target PG version</div>
        <div className="val">{config?.pgVersion ?? '—'}</div>
        <div className="k">Read-only</div>
        <div className="val">{config ? String(config.readOnly) : '—'}</div>
        <div className="k">Ollama host</div>
        <div className="val">{config?.ollamaHost ?? '—'}</div>
        <div className="k">Ollama model</div>
        <div className="val">{config?.ollamaModel ?? '—'}</div>
      </div>

      <div className="divider" />

      <button className="btn primary" disabled={testing} onClick={() => void test()}>
        {testing ? 'Testing…' : 'Test connection'}
      </button>
      {result ? (
        <div className={`status-line ${result.ok ? 'ok' : 'err'}`}>{result.text}</div>
      ) : null}

      <p className="note">
        Configuration is read from environment variables (TERRABASE_DATABASE_URL, TERRABASE_PG_VERSION,
        TERRABASE_READ_ONLY, OLLAMA_HOST, OLLAMA_MODEL) when the app launches. Set them and relaunch to
        connect a database — analysis works without one.
      </p>
    </div>
  );
}
