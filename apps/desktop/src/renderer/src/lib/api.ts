// Typed accessor for the preload-exposed bridge. The renderer touches the engine
// only through this object.
export const api = window.terrabase;

export type {
  ActivityRecord,
  ActiveConnection,
  AnalyzeOpts,
  ConfigView,
  DbEntry,
  DbResult,
  DiscoverResult,
  LedgerEntry,
  ProjectGroup,
  Proposal,
  SafetyReport,
  ServerProbe,
  Verdict,
} from '../../../shared/api';
