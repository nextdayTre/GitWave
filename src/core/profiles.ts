/** A signature describes an oscillator, never the session in which it was used. */
import { defaultAgentConfig, normalizeAgentPatch } from "./agent.ts";
import type { AgentOscConfig, AgentOscPatch } from "./agent.ts";

export type Profile = Pick<AgentOscConfig,
  "id" | "name" | "role" | "colorToken" | "customColor" | "formula" | "params">;

export function profileId(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase().replace(/\s+/g, "-").slice(0, 32) : "";
}

export function signatureOf(cfg: AgentOscConfig): Profile {
  const { id, name, role, colorToken, customColor, formula, params } = cfg;
  return { id, name, role, colorToken, customColor, formula, params: { ...params } };
}

export function preset(id: string): AgentOscConfig {
  const base = defaultAgentConfig();
  if (id === base.id) return base;
  if (id === "astra") {
    return normalizeAgentPatch(base, {
      id, name: "Astra", formula: "fm", color: "#52e5ff",
      params: { carrier: 3, modRatio: 1.5, modDepth: 0.72, detune: 0.08 },
    });
  }
  return normalizeAgentPatch(base, { id, name: id });
}

export function readProfile(value: unknown): Profile | null {
  if (!value || typeof value !== "object") return null;
  const patch = value as AgentOscPatch;
  const id = profileId(patch.id);
  if (!id) return null;
  return signatureOf(normalizeAgentPatch(preset(id), { ...patch, id }));
}

/** A new collaborator inherits the pod's location/connection, never the last task or timbre. */
export function recallAgent(current: AgentOscConfig, profile: Profile): AgentOscConfig {
  const { repo, visible, liveConnected, minimized } = current;
  return { ...defaultAgentConfig(), ...profile, params: { ...profile.params },
    repo, visible, liveConnected, minimized };
}
