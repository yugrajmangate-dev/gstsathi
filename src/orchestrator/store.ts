// Durable run state in SQLite (built into Node): runs, step outputs and an audit trail
// of events. A run can be resumed after a crash: finished steps are not repeated.
import { DatabaseSync } from 'node:sqlite';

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
`;

export type RunStatus = 'running' | 'done' | 'failed';

export interface RunEvent {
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
}

const now = () => new Date().toISOString();

export class RunStore {
  private readonly db: DatabaseSync;

  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }

  close() {
    this.db.close();
  }

  createRun(id: string, input: unknown) {
    this.db
      .prepare('insert into runs (id, status, input, created_at) values (?, ?, ?, ?) on conflict (id) do update set status = excluded.status, finished_at = null')
      .run(id, 'running', JSON.stringify(input), now());
  }

  runStatus(id: string): RunStatus | null {
    const row = this.db.prepare('select status from runs where id = ?').get(id) as { status: RunStatus } | undefined;
    return row?.status ?? null;
  }

  finishRun(id: string, status: Exclude<RunStatus, 'running'>) {
    this.db.prepare('update runs set status = ?, finished_at = ? where id = ?').run(status, now(), id);
  }

  // Output of a step that finished in an earlier attempt of this run, if any.
  completedOutput(runId: string, name: string): unknown {
    const row = this.db.prepare("select output from steps where run_id = ? and name = ? and status = 'done'").get(runId, name) as
      | { output: string }
      | undefined;
    return row ? JSON.parse(row.output) : undefined;
  }

  startStep(runId: string, name: string, attempt: number) {
    this.db
      .prepare(
        `insert into steps (run_id, name, status, attempts, started_at) values (?, ?, 'running', ?, ?)
         on conflict (run_id, name) do update set status = 'running', attempts = excluded.attempts, error = null`,
      )
      .run(runId, name, attempt, now());
  }

  finishStep(runId: string, name: string, output: unknown) {
    this.db
      .prepare("update steps set status = 'done', output = ?, finished_at = ? where run_id = ? and name = ?")
      .run(JSON.stringify(output), now(), runId, name);
  }

  failStep(runId: string, name: string, error: string) {
    this.db.prepare("update steps set status = 'failed', error = ?, finished_at = ? where run_id = ? and name = ?").run(error, now(), runId, name);
  }

  steps(runId: string): StepRecord[] {
    return this.db.prepare('select name, status, attempts, error from steps where run_id = ? order by started_at, rowid').all(runId) as unknown as StepRecord[];
  }

  log(runId: string, step: string | null, type: string, data: Record<string, unknown> = {}) {
    this.db.prepare('insert into events (run_id, step, type, data, at) values (?, ?, ?, ?, ?)').run(runId, step, type, JSON.stringify(data), now());
  }

  events(runId: string): RunEvent[] {
    const rows = this.db.prepare('select step, type, data, at from events where run_id = ? order by id').all(runId) as {
      step: string | null;
      type: string;
      data: string;
      at: string;
    }[];
    return rows.map((r) => ({ step: r.step, type: r.type, data: JSON.parse(r.data) as Record<string, unknown>, at: r.at }));
  }
}
