import { normalizeAgentPatch } from "../core/agent.ts";
import type { AgentOscConfig, AgentOscPatch } from "../core/agent.ts";
import { preset, profileId, readProfile, recallAgent, signatureOf } from "../core/profiles.ts";
import type { Profile } from "../core/profiles.ts";
import type { Commit } from "../core/types.ts";

type Store = Pick<Storage, "getItem" | "setItem">;
const BANK = "gitwave:oscillators:v1";
const ACTIVE = "gitwave:oscillator-active:v1";

/** Optional local preferences. No tasks, repo paths or connection state in the profile bank. */
export class Oscillators {
  profiles = new Map<string, Profile>();
  credits = new Map<string, Profile[]>();
  revision = 0;
  private store: Store | null = null;
  private creditKey = "";
  private sessionCredits = new Map<string, Map<string, Profile[]>>();

  constructor() {
    for (const id of ["antigravity", "astra"]) this.profiles.set(id, signatureOf(preset(id)));
  }

  private read(key: string): unknown[] {
    try {
      const data = JSON.parse(this.store?.getItem(key) ?? "[]");
      return Array.isArray(data) ? data : [];
    } catch { return []; }
  }

  private write(key: string, data: unknown): boolean {
    try {
      if (!this.store) return false;
      this.store.setItem(key, JSON.stringify(data));
      return true;
    } catch { return false; }
  }

  private readBank() {
    for (const value of this.read(BANK)) {
      const profile = readProfile(value);
      if (profile) this.profiles.set(profile.id, profile);
    }
  }

  restore(store: Store | null): AgentOscConfig {
    this.store = store;
    this.readBank();
    const last = this.profiles.get(profileId(this.read(ACTIVE)[0]));
    return last ? { ...recallAgent(preset(last.id), last), visible: true } : preset("antigravity");
  }

  apply(current: AgentOscConfig, patch: AgentOscPatch): AgentOscConfig {
    const id = profileId(patch.id);
    const switching = id && id !== current.id;
    if (switching) this.readBank();
    const base = switching ? recallAgent(current, this.profiles.get(id) ?? preset(id)) : current;
    const next = normalizeAgentPatch(base, { ...patch, id: id || base.id });
    // An empty id is a link preview. Only explicit selection leaves preview mode.
    if (!next.id) return next;
    const profile = signatureOf(next);
    const tuned = JSON.stringify(profile) !== JSON.stringify(this.profiles.get(next.id));
    if (tuned) {
      this.readBank();
      this.profiles.set(next.id, profile);
      this.write(BANK, [...this.profiles.values()]);
      this.revision++;
    }
    if (id || tuned) this.write(ACTIVE, [next.id]);
    return next;
  }

  openRepo(repoId: string) {
    const key = "gitwave:credits:v1:" + repoId;
    if (this.creditKey === key) return;
    this.creditKey = key;
    this.credits = this.sessionCredits.get(key) ?? new Map();
    this.revision++;
    if (this.sessionCredits.has(key)) return;
    for (const row of this.read(key)) {
      if (!Array.isArray(row) || typeof row[0] !== "string" || !Array.isArray(row[1])) continue;
      const profiles = row[1].map(readProfile).filter((p): p is Profile => !!p);
      if (profiles.length) this.credits.set(row[0], profiles);
    }
  }

  /** Freeze the signed timbre at attribution time, even if the pod is retuned later. */
  toggleCredit(sha: string, cfg: AgentOscConfig): boolean {
    if (!cfg.id || !sha || !this.creditKey) return false;
    const existing = this.credits.get(sha) ?? [];
    const next = existing.filter((p) => p.id !== cfg.id);
    if (next.length === existing.length) next.push(signatureOf(cfg));
    if (next.length) this.credits.set(sha, next);
    else this.credits.delete(sha);
    this.revision++;
    const persisted = this.write(this.creditKey, [...this.credits]);
    if (persisted) this.sessionCredits.delete(this.creditKey);
    else this.sessionCredits.set(this.creditKey, this.credits);
    return persisted;
  }

  forCommit(commit: Commit): Profile[] {
    const manual = this.credits.get(commit.sha) ?? [];
    const model = profileId(commit.agent?.model);
    const known = model && this.profiles.get(model);
    if (!known || manual.some((p) => p.id === known.id)) return manual;
    return [known, ...manual];
  }
}
