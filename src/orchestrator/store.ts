// Durable run state in SQLite (built into Node): runs, step outputs and an audit trail
// of events. A run can be resumed after a crash: finished steps are not repeated.
import { DatabaseSync, type StatementSync } from 'node:sqlite';

const SCHEMA = `
create table if not exists runs (
  id text primary key, status text not null, input text not null,
  created_at text not null, finished_at text
);
create table if not exists steps (
  run_id text not null, name text not null, status text not null, attempts integer not null,
  output text, error text, started_at text not null, finished_at text,
  primary key (run_id, name)
);
create table if not exists events (
  id integer primary key autoincrement, run_id text not null, step text,
  type text not null, data text not null, at text not null
);
create index if not exists events_by_run on events (run_id, id);
create table if not exists run_meta (run_id text primary key, meta text not null);
create table if not exists decisions (
  run_id text not null, kind text not null, ref text not null, action text not null,
  note text, at text not null, primary key (run_id, kind, ref)
);
create table if not exists files (
  run_id text not null, id text not null, name text, mime_type text not null, base64 text not null,
  primary key (run_id, id)
);
`;

// Every table that holds rows of a run, for deleting them.
const RUN_TABLES = ['events', 'steps', 'decisions', 'run_meta', 'files'];

export type RunStatus = 'running' | 'done' | 'failed';

export interface RunEvent {
  id: number;
  step: string | null;
  type: string;
  data: Record<string, unknown>;
  at: string;
}

export interface StepRecord {
  name: string;
  status: RunStatus;
  attempts: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface RunRecord<M = Record<string, unknown>> {
  id: string;
  status: RunStatus;
  createdAt: string;
  finishedAt: string | null;
  meta: M;
}

// A file a run reads, such as an invoice scan, kept apart from the run's input so that
// reading a run's state does not load every upload.
export interface StoredFile {
  id: string;
  name?: string;
  mimeType: string;
  base64: string;
}

// A person's decision on something an agent produced, such as approving a follow-up draft.
export interface Decision {
  kind: string;
  ref: string;
  action: string;
  note: string | null;
  at: string;
}

const now = () => new Date().toISOString();

export class RunStore {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();

  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }

  // Each SQL statement is prepared once and reused.
  private sql(text: string): StatementSync {
    let statement = this.statements.get(text);
    if (!statement) {
      statement = this.db.prepare(text);
      this.statements.set(text, statement);
    }
    return statement;
  }

  close() {
    this.db.close();
  }

  createRun(id: string, input: unknown) {
    this
      .sql('insert into runs (id, status, input, created_at) values (?, ?, ?, ?) on conflict (id) do update set status = excluded.status, finished_at = null')
      .run(id, 'running', JSON.stringify(input), now());
  }

  runStatus(id: string): RunStatus | null {
    const row = this.sql('select status from runs where id = ?').get(id) as { status: RunStatus } | undefined;
    return row?.status ?? null;
  }

  finishRun(id: string, status: Exclude<RunStatus, 'running'>) {
    this.sql('update runs set status = ?, finished_at = ? where id = ?').run(status, now(), id);
  }

  // Output of a step that finished in an earlier attempt of this run, if any.
  completedOutput(runId: string, name: string): unknown {
    const row = this.sql("select output from steps where run_id = ? and name = ? and status = 'done'").get(runId, name) as
      | { output: string }
      | undefined;
    return row ? JSON.parse(row.output) : undefined;
  }

  startStep(runId: string, name: string, attempt: number) {
    this
      .sql(
        `insert into steps (run_id, name, status, attempts, started_at) values (?, ?, 'running', ?, ?)
         on conflict (run_id, name) do update set status = 'running', attempts = excluded.attempts, error = null`,
      )
      .run(runId, name, attempt, now());
  }

  finishStep(runId: string, name: string, output: unknown) {
    this
      .sql("update steps set status = 'done', output = ?, finished_at = ? where run_id = ? and name = ?")
      .run(JSON.stringify(output), now(), runId, name);
  }

  failStep(runId: string, name: string, error: string) {
    this.sql("update steps set status = 'failed', error = ?, finished_at = ? where run_id = ? and name = ?").run(error, now(), runId, name);
  }

  steps(runId: string): StepRecord[] {
    return this
      .sql('select name, status, attempts, error, started_at as startedAt, finished_at as finishedAt from steps where run_id = ? order by started_at, rowid')
      .all(runId) as unknown as StepRecord[];
  }

  // Outputs of the finished steps, in the order they ran.
  outputs(runId: string): Record<string, unknown> {
    const rows = this.sql("select name, output from steps where run_id = ? and status = 'done' order by started_at, rowid").all(runId) as {
      name: string;
      output: string;
    }[];
    return Object.fromEntries(rows.map((r) => [r.name, JSON.parse(r.output) as unknown]));
  }

  log(runId: string, step: string | null, type: string, data: Record<string, unknown> = {}) {
    this.sql('insert into events (run_id, step, type, data, at) values (?, ?, ?, ?, ?)').run(runId, step, type, JSON.stringify(data), now());
  }

  lastEventId(runId: string): number {
    return (this.sql('select max(id) as id from events where run_id = ?').get(runId) as { id: number | null }).id ?? 0;
  }

  // The audit trail, optionally only the events after a given event id.
  events(runId: string, afterId = 0): RunEvent[] {
    const rows = this.sql('select id, step, type, data, at from events where run_id = ? and id > ? order by id').all(runId, afterId) as {
      id: number;
      step: string | null;
      type: string;
      data: string;
      at: string;
    }[];
    return rows.map((r) => ({ id: r.id, step: r.step, type: r.type, data: JSON.parse(r.data) as Record<string, unknown>, at: r.at }));
  }

  setMeta(runId: string, meta: object) {
    this.sql('insert into run_meta (run_id, meta) values (?, ?) on conflict (run_id) do update set meta = excluded.meta').run(runId, JSON.stringify(meta));
  }

  run<M = Record<string, unknown>>(runId: string): RunRecord<M> | null {
    const row = this
      .sql('select r.id, r.status, r.created_at, r.finished_at, m.meta from runs r left join run_meta m on m.run_id = r.id where r.id = ?')
      .get(runId) as { id: string; status: RunStatus; created_at: string; finished_at: string | null; meta: string | null } | undefined;
    if (!row) return null;
    return { id: row.id, status: row.status, createdAt: row.created_at, finishedAt: row.finished_at, meta: (row.meta ? JSON.parse(row.meta) : {}) as M };
  }

  // The initial state the run was started with.
  initialState<S>(runId: string): S | null {
    const row = this.sql('select input from runs where id = ?').get(runId) as { input: string } | undefined;
    return row ? (JSON.parse(row.input) as S) : null;
  }

  runIdsWithStatus(status: RunStatus): string[] {
    return (this.sql('select id from runs where status = ? order by created_at').all(status) as { id: string }[]).map((r) => r.id);
  }

  // Records (or changes) a person's decision and adds it to the audit trail.
  decide(runId: string, kind: string, ref: string, action: string, note: string | null = null): Decision {
    const decision: Decision = { kind, ref, action, note, at: now() };
    this
      .sql(
        `insert into decisions (run_id, kind, ref, action, note, at) values (?, ?, ?, ?, ?, ?)
         on conflict (run_id, kind, ref) do update set action = excluded.action, note = excluded.note, at = excluded.at`,
      )
      .run(runId, kind, ref, action, note, decision.at);
    this.log(runId, null, 'decision', { kind, ref, action, ...(note ? { note } : {}) });
    return decision;
  }

  decisions(runId: string): Decision[] {
    return this.sql('select kind, ref, action, note, at from decisions where run_id = ? order by at').all(runId) as unknown as Decision[];
  }

  // Keeps a run's files; saving the same file again (on a resume) changes nothing.
  saveFiles(runId: string, files: StoredFile[]) {
    const insert = this.sql('insert into files (run_id, id, name, mime_type, base64) values (?, ?, ?, ?, ?) on conflict (run_id, id) do nothing');
    for (const f of files) insert.run(runId, f.id, f.name ?? null, f.mimeType, f.base64);
  }

  file(runId: string, id: string): StoredFile | null {
    const row = this.sql('select id, name, mime_type as mimeType, base64 from files where run_id = ? and id = ?').get(runId, id) as
      | { id: string; name: string | null; mimeType: string; base64: string }
      | undefined;
    return row ? { id: row.id, ...(row.name === null ? {} : { name: row.name }), mimeType: row.mimeType, base64: row.base64 } : null;
  }

  // Deletes runs created before the given time, with everything recorded about them.
  deleteRunsBefore(isoTime: string): number {
    this.db.exec('begin');
    try {
      for (const table of RUN_TABLES) this.sql(`delete from ${table} where run_id in (select id from runs where created_at < ?)`).run(isoTime);
      const { changes } = this.sql('delete from runs where created_at < ?').run(isoTime);
      this.db.exec('commit');
      return Number(changes);
    } catch (err) {
      this.db.exec('rollback');
      throw err;
    }
  }
}
