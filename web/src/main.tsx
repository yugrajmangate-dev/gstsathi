import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, type Health } from './api.js';
import { Home } from './Home.js';
import { RunPage } from './RunPage.js';
import './styles.css';

const runFromHash = () => /^#\/runs\/([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;

function Mark() {
  return (
    <svg width="28" height="28" viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#0f766e" />
      <path d="M18 33l9 9 19-20" fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function App() {
  const [runId, setRunId] = useState(runFromHash);
  const [health, setHealth] = useState<Health | null>(null);

  useEffect(() => {
    const onHash = () => {
      setRunId(runFromHash());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    api.health().then(setHealth, () => setHealth(null));
  }, []);

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="#/">
            <Mark />
            <span>GSTSathi</span>
            <small>GST close by a team of AI agents</small>
          </a>
          <span className="spacer" />
          {health && (
            <span className={`chip ${health.models.gemini ? 'ok' : 'neutral'}`} title={health.models.gemini ?? 'No Gemini API key on this server'}>
              {health.models.gemini ? 'Gemini connected' : 'Offline demo model'}
            </span>
          )}
        </div>
      </header>
      <main className="page">{runId ? <RunPage key={runId} id={runId} /> : <Home health={health} />}</main>
      <footer className="footer">
        Decision support, not legal or tax advice. Rules follow the CGST Act and GST 2.0 rates as of December 2026; check them with your tax adviser.
      </footer>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
