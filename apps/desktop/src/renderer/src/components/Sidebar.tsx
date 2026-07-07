export type View = 'databases' | 'propose' | 'activity' | 'history' | 'settings';

const NAV: { id: View; label: string; icon: string }[] = [
  { id: 'databases', label: 'Databases', icon: '⛁' },
  { id: 'propose', label: 'Propose', icon: '◈' },
  { id: 'activity', label: 'Activity', icon: '✳' },
  { id: 'history', label: 'History', icon: '▤' },
  { id: 'settings', label: 'Settings', icon: '⚙' },
];

interface Props {
  view: View;
  onSelect: (v: View) => void;
  connected: boolean;
  connectionLabel: string | null;
}

export function Sidebar({ view, onSelect, connected, connectionLabel }: Props) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="mark">T</span>
        <span>
          <div className="name">terrabase</div>
          <div className="sub">Strata</div>
        </span>
      </div>

      <nav className="nav">
        {NAV.map((n) => (
          <button
            key={n.id}
            className={n.id === view ? 'active' : ''}
            onClick={() => onSelect(n.id)}
          >
            <span className="ico">{n.icon}</span>
            {n.label}
          </button>
        ))}
      </nav>

      <div className="spacer" />

      <div className="db-pill" title={connectionLabel ?? 'No database selected'}>
        <span className={`dot ${connected ? 'on' : 'off'}`} />
        {connected ? connectionLabel : 'Analysis-only'}
      </div>
    </aside>
  );
}
