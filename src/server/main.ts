// Starts the GSTSathi server: `npm run dev` while developing, `npm start` after `npm run build`.
// Settings come from the environment or a local .env file (see .env.example).
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { GeminiProvider } from '../llm/provider.js';
import { RunStore } from '../orchestrator/store.js';
import { createApp } from './app.js';
import { startKeepAwake } from './keepAwake.js';

if (existsSync('.env')) process.loadEnvFile('.env');

const port = Number(process.env.PORT) || 3000;
const dbPath = resolve(process.env.DATABASE_PATH || 'data/gstsathi.db');
mkdirSync(dirname(dbPath), { recursive: true });
const store = new RunStore(dbPath);

const key = process.env.GEMINI_API_KEY?.trim();
const model = process.env.GEMINI_MODEL?.trim() || 'gemini-flash-lite-latest';
const app = createApp({
  store,
  publicDir: resolve(process.env.PUBLIC_DIR || 'public'),
  liveModel: key ? { name: `gemini:${model}`, create: () => new GeminiProvider(key, model) } : null,
  trustProxy: process.env.TRUST_PROXY === '1',
  limits: {
    liveRunsPerDay: Number(process.env.LIVE_RUNS_PER_DAY) || 25,
    liveRunsPerIpPerHour: Number(process.env.LIVE_RUNS_PER_IP_PER_HOUR) || 4,
  },
});

// Uploaded invoices are business data: runs are kept for 24 hours only.
const sweep = () => {
  const deleted = store.deleteRunsBefore(new Date(Date.now() - 24 * 3_600_000).toISOString());
  if (deleted) console.log(`Deleted ${deleted} run(s) older than 24 hours.`);
};
sweep();
setInterval(sweep, 3_600_000).unref();

const resumed = app.resumeInterrupted();
if (resumed.length) console.log(`Resumed ${resumed.length} interrupted run(s).`);

app.server.listen(port, () => {
  console.log(`GSTSathi on http://localhost:${port} (models: scripted${key ? `, gemini:${model}` : '; set GEMINI_API_KEY to add Gemini'})`);
});

// On Render, RENDER_EXTERNAL_URL is the service's public address.
const keep = startKeepAwake({ url: process.env.KEEP_AWAKE_URL || process.env.RENDER_EXTERNAL_URL, until: process.env.KEEP_AWAKE_UNTIL });
if (keep) console.log(`Keep-awake: visiting ${keep.target} every 10 minutes until ${new Date(keep.until).toISOString()}.`);

// Runs in progress are durable: they resume at their unfinished step on the next start.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    app.server.close();
    process.exit(0);
  });
}
