import type { LlmProvider } from '../llm/provider.js';

export type Language = 'en' | 'hi' | 'mr';

export interface Business {
  gstin: string;
  name: string;
  sector?: string; // e.g. "restaurant", used for Section 17(5) exceptions
}

// What every agent gets: the model, the business, the period, and a logger that
// writes to the run's audit trail.
export interface AgentContext {
  llm: LlmProvider;
  business: Business;
  period: string; // yyyy-mm
  today: string; // yyyy-mm-dd
  log: (type: string, data: Record<string, unknown>) => void;
}
