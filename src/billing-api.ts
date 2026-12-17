import { api } from "./contracts";
import { costSchema, fullSummary, normalizeAttempt, ratesSchema, type Rate } from "./billing-data";

export function readRates(token: string, signal: AbortSignal) {
  return api("/billing/rates", { token, signal, schema:ratesSchema });
}

export function saveRates(token: string, revision: number, rates: Rate[]) {
  return api("/billing/rates", { token, method:"PUT", body:{ revision, rates }, schema:ratesSchema, expected:200 });
}

export async function queryCosts(token: string, signal: AbortSignal, cursor?: string, logical_id?: string) {
  const result = await api("/billing/query", { token, signal, body:{ cursor, logical_id, limit:100 }, schema:costSchema });
  return { rows:result.attempts.map(normalizeAttempt), next:result.next_cursor, gaps:result.gaps,
    cache:result.summary.cache, total:result.summary.attempts, totals:fullSummary(result.summary) };
}
