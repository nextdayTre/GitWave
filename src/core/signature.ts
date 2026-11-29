/**
 * signature.ts — the `ag=` agent-signature codec.
 *
 * A GitWave link can carry the agent's visual signature next to the view:
 * `#gw=<view>&ag=<signature>`. The payload is the exact wire format the DSH
 * plugin understands, so the same face travels between both instruments.
 *
 * Pure and deterministic: no DOM, no Date.now(), no randomness. The colour is
 * always an explicit six-digit hex — theme tokens never leak into the payload.
 */

import type { AgentOscConfig } from "./agent.ts";
import { AGENT_FORMULAS, defaultAgentConfig, normalizeAgentPatch } from "./agent.ts";
import { base64UrlDecode, base64UrlEncode, readHashParam } from "./share.ts";

export const SIGNATURE_BUDGET = 512;
export const SIGNATURE_KEY = "ag";

const HEX6_RE = /^#[0-9a-f]{6}$/;
const FORMULA_IDS = new Set<string>(AGENT_FORMULAS.map((formula) => formula.id));

export interface CanonicalSignature {
  v: 1;
  name: string;
  color: string;
  formula: string;
  carrier: number;
  modRatio: number;
  modDepth: number;
  fold: number;
  detune: number;
  symmetry: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function param(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * The canonical payload for one agent at one resolved hex colour.
 * A malformed colour is programmer error, so it throws.
 */
export function canonicalSignature(agent: AgentOscConfig, colorHex: string): CanonicalSignature {
  if (typeof colorHex !== "string" || !HEX6_RE.test(colorHex)) {
    throw new Error(`agent signature colour must be six-digit hex like #2eead8: ${String(colorHex)}`);
  }
  const normalized = normalizeAgentPatch(defaultAgentConfig(), {
    name: agent.name,
    color: colorHex,
    formula: agent.formula,
    params: {
      carrier: agent.params.carrier,
      modRatio: agent.params.modRatio,
      modDepth: agent.params.modDepth,
      fold: agent.params.fold,
      detune: agent.params.detune,
      symmetry: agent.params.symmetry,
    },
  });
  return {
    v: 1,
    name: normalized.name,
    color: colorHex,
    formula: normalized.formula,
    carrier: normalized.params.carrier,
    modRatio: normalized.params.modRatio,
    modDepth: normalized.params.modDepth,
    fold: normalized.params.fold,
    detune: normalized.params.detune,
    symmetry: normalized.params.symmetry,
  };
}

/** base64url payload (no `ag=` prefix). */
export function encodeSignature(agent: AgentOscConfig, colorHex: string): string {
  return base64UrlEncode(JSON.stringify(canonicalSignature(agent, colorHex)));
}

/**
 * Parse an `ag=` payload (with or without `#` / `ag=` prefixes) back to a
 * normalized agent config. Any failure — version mismatch, bad base64, bad
 * JSON shape, bad formula, bad colour, over budget — returns null.
 */
export function decodeSignature(text: string): AgentOscConfig | null {
  try {
    if (typeof text !== "string") return null;
    let payload = text.trim();
    if (payload.startsWith("#")) payload = payload.slice(1);
    if (payload.startsWith(`${SIGNATURE_KEY}=`)) {
      payload = payload.slice(SIGNATURE_KEY.length + 1);
    }
    if (!payload || payload.length > SIGNATURE_BUDGET) return null;

    const parsed: unknown = JSON.parse(base64UrlDecode(payload));
    if (!isRecord(parsed)) return null;
    if (parsed.v !== 1) return null;
    if (typeof parsed.name !== "string") return null;
    if (typeof parsed.color !== "string" || !HEX6_RE.test(parsed.color)) return null;
    if (typeof parsed.formula !== "string" || !FORMULA_IDS.has(parsed.formula)) return null;

    return normalizeAgentPatch(defaultAgentConfig(), {
      name: parsed.name,
      color: parsed.color,
      formula: parsed.formula,
      params: {
        carrier: param(parsed, "carrier"),
        modRatio: param(parsed, "modRatio"),
        modDepth: param(parsed, "modDepth"),
        fold: param(parsed, "fold"),
        detune: param(parsed, "detune"),
        symmetry: param(parsed, "symmetry"),
      },
    });
  } catch {
    return null;
  }
}

/** The fragment form appended after the view: `ag=<payload>`. */
export function signatureFragment(agent: AgentOscConfig, colorHex: string): string {
  return `${SIGNATURE_KEY}=${encodeSignature(agent, colorHex)}`;
}

/** Pull the `ag=` payload out of a location.hash (null when absent/corrupt). */
export function readSignatureFragment(hash: string): string | null {
  return readHashParam(hash, SIGNATURE_KEY);
}
