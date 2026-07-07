import { useEffect, useState } from 'react';
import { api, type ActiveConnection, type ConfigView } from './lib/api';
import { Sidebar, type View } from './components/Sidebar';
import { DatabasesView } from './components/DatabasesView';
import { ProposeView } from './components/ProposeView';
import { ActivityView } from './components/ActivityView';
import { HistoryView } from './components/HistoryView';
import { SettingsView } from './components/SettingsView';

const TITLES: Record<View, string> = {
  databases: 'Databases',
  propose: 'Propose migration',
  activity: 'Intelligence activity',
  history: 'Migration history',
  settings: 'Settings',
};

type Theme = 'dark' | 'light';

export function App() {
  const [view, setView] = useState<View>('databases');
  const [config, setConfig] = useState<ConfigView | null>(null);
  const [active, setActive] = useState<ActiveConnection | null>(null);
  const [theme, setTheme] = useState<Theme>('dark');

  useEffect(() => {
    void api.getConfig().then(setConfig);
    void api.activeConnection().then(setActive);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const connectionLabel = active ? `${active.label} · ${active.host}:${active.port}` : null;

  return (
    <div className="shell">
      <Sidebar
        view={view}
        onSelect={setView}
        connected={Boolean(active)}
        connectionLabel={connectionLabel}
      />
      <div className="main">
        <header className="topbar">
          <h1>{TITLES[view]}</h1>
          <div className="actions">
            <button
              className="icon-btn"
              title="Toggle theme"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? '☾' : '☀'}
            </button>
          </div>
        </header>
        <main className="content">
          {view === 'databases' ? (
            <DatabasesView active={active} onConnected={setActive} />
          ) : null}
          {view === 'propose' ? <ProposeView pgDefault={config?.pgVersion ?? 16} /> : null}
          {view === 'activity' ? <ActivityView /> : null}
          {view === 'history' ? <HistoryView key={active?.id ?? 'none'} /> : null}
          {view === 'settings' ? <SettingsView config={config} active={active} /> : null}
        </main>
      </div>
    </div>
  );
}
