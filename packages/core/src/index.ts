export {
  SeveritySchema,
  SEVERITY_RANK,
  DiagnosticSchema,
  SafetyReportSchema,
  summarize,
  type Severity,
  type Diagnostic,
  type SafetyReport,
} from './types.js';

export {
  TerrabaseError,
  ParseError,
  NoDatabaseError,
  NoLlmError,
  NoTargetError,
  ReadOnlyError,
  type TerrabaseErrorCode,
} from './errors.js';

export { redactDsn, safeConnectionInfo, type SafeConnectionInfo } from './redact.js';

export { DEFAULT_PG_VERSION, parsePgMajor, atLeast } from './pg-version.js';

export { loadConfig, type TerrabaseConfig } from './config.js';

export {
  activityLogPath,
  targetIdFromDsn,
  appendActivity,
  readActivity,
  ActivityRecordSchema,
  ActivityProjectSchema,
  type ActivityRecord,
  type ActivityProject,
  type AppendActivityOptions,
  type ReadActivityOptions,
} from './activity.js';
