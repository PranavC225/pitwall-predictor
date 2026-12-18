// Mock race simulator: perturbs stored predictions. Swap the body of `perturb` for a real
// Monte Carlo later; the input and output shapes are the contract.
import { podiumProbs } from "./model";

export const STRATEGIES = [
  { id: "standard", label: "Standard" },
  { id: "one_stop", label: "One-stop" },
  { id: "two_stop", label: "Two-stop" },
  { id: "undercut", label: "Early undercut" },
  { id: "long_first", label: "Long first stint" },
] as const;
export type StrategyId = (typeof STRATEGIES)[number]["id"];

export interface SimDriver {
  driver_id: string;
  code: string;
  p_win: number;
  wet_skill: number;
}
export interface SimParams {
  strategies: Record<string, string>;
  rain_prob: number;
  sc_prob: number;
  n_sims: number;
}
export interface SimResult {
  driver_id: string;
  p_win: number;
  p_podium: number;
}

function strategyShift(id: string, rain: number, sc: number): number {
  switch (id) {
    case "one_stop":
      return 0.12 * (1 - sc) - 0.12 * rain;
    case "two_stop":
      return -0.06 + 0.3 * sc;
    case "undercut":
      return 0.08 - 0.14 * sc;
    case "long_first":
      return -0.05 + 0.25 * sc + 0.15 * rain;
    default:
      return 0;
  }
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function perturb(drivers: SimDriver[], params: SimParams, seedKey = ""): SimResult[] {
  if (drivers.length === 0) return [];
  const rain = Math.min(1, Math.max(0, params.rain_prob));
  const sc = Math.min(1, Math.max(0, params.sc_prob));
  const nSims = Math.max(1, params.n_sims);
  const rand = mulberry32(
    hashString(`${seedKey}|${JSON.stringify(params.strategies)}|${rain}|${sc}|${nSims}`),
  );
  const gauss = () => {
    const u = Math.max(rand(), 1e-9);
    const v = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  // Safety cars bunch the field up, so the favourite's edge shrinks.
  const temper = 1 - 0.35 * sc;
  const noiseScale = 0.6 / Math.sqrt(nSims);
  const logits = drivers.map((d) => {
    const base = Math.log(Math.max(d.p_win, 1e-9)) * temper;
    const strat = strategyShift(params.strategies[d.code] ?? "standard", rain, sc);
    const wet = 1.2 * rain * (d.wet_skill - 0.8);
    return base + strat + wet + gauss() * noiseScale;
  });
  const max = Math.max(...logits);
  const exps = logits.map((l) => Math.exp(l - max));
  const total = exps.reduce((a, b) => a + b, 0);
  const pWin = exps.map((e) => e / total);
  const pPod = podiumProbs(pWin);
  const round = (v: number) => Math.round(v * 1e5) / 1e5;
  return drivers.map((d, i) => ({
    driver_id: d.driver_id,
    p_win: round(pWin[i] ?? 0),
    p_podium: round(pPod[i] ?? 0),
  }));
}

/** The field a simulation perturbs: one race and stage's base odds joined to each driver's code and wet skill,
 * ordered by code. Shared by the server's simulateRace and the static build's in-browser simulation. */
export function simulationField(
  preds: { driver_id: string; p_win: number }[],
  drivers: { id: string; code: string; wet_skill: number }[],
): SimDriver[] {
  const byId = new Map(drivers.map((d) => [d.id, d]));
  return preds
    .map((p) => {
      const d = byId.get(p.driver_id);
      return d
        ? { driver_id: p.driver_id, code: d.code, p_win: p.p_win, wet_skill: d.wet_skill }
        : null;
    })
    .filter((r): r is NonNullable<typeof r> => r !== null)
    .sort((a, b) => a.code.localeCompare(b.code));
}
