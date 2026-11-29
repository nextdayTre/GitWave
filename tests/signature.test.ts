import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canonicalSignature,
  decodeSignature,
  encodeSignature,
  readSignatureFragment,
  SIGNATURE_BUDGET,
  signatureFragment,
} from "../src/core/signature.ts";
import {
  AGENT_FORMULAS,
  defaultAgentConfig,
  normalizeAgentPatch,
} from "../src/core/agent.ts";

const COLOR = "#2eead8";
const PARAMS = {
  carrier: 3.4,
  modRatio: 1.75,
  modDepth: 1.2,
  fold: 1.6,
  detune: 0.9,
  symmetry: -0.4,
};

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function sampleAgent() {
  return normalizeAgentPatch(defaultAgentConfig(), {
    name: "Orbit Notes",
    color: COLOR,
    formula: "chebyshev",
    params: PARAMS,
  });
}

test("signature: name, colour, formula and all six params round-trip", () => {
  const source = sampleAgent();
  const payload = canonicalSignature(source, COLOR);
  assert.deepEqual(Object.keys(payload), [
    "v",
    "name",
    "color",
    "formula",
    "carrier",
    "modRatio",
    "modDepth",
    "fold",
    "detune",
    "symmetry",
  ]);
  assert.equal(payload.v, 1);
  assert.equal(payload.name, "Orbit Notes");
  assert.equal(payload.color, COLOR);
  assert.equal(payload.formula, "chebyshev");

  const decoded = decodeSignature(encodeSignature(source, COLOR));
  assert.ok(decoded);
  assert.equal(decoded.name, "Orbit Notes");
  assert.equal(decoded.customColor, COLOR);
  assert.equal(decoded.formula, "chebyshev");
  assert.deepEqual(decoded.params, PARAMS);
  assert.equal(decoded.visible, false);
  assert.equal(decoded.activity, "idle");
});

test("signature: every one of the seven formulas round-trips", () => {
  for (const meta of AGENT_FORMULAS) {
    const source = normalizeAgentPatch(defaultAgentConfig(), {
      color: COLOR,
      formula: meta.id,
    });
    const decoded = decodeSignature(encodeSignature(source, COLOR));
    assert.ok(decoded, meta.id);
    assert.equal(decoded.formula, meta.id);
    assert.equal(decoded.customColor, COLOR);
  }
});

test("signature: the explicit colour wins over the agent's own colour", () => {
  const source = normalizeAgentPatch(defaultAgentConfig(), {
    name: "Forced",
    color: "#111111",
  });
  assert.equal(canonicalSignature(source, "#222222").color, "#222222");
  const decoded = decodeSignature(encodeSignature(source, "#222222"));
  assert.ok(decoded);
  assert.equal(decoded.customColor, "#222222");
});

test("signature: non-ASCII names survive the UTF-8 payload", () => {
  const source = normalizeAgentPatch(defaultAgentConfig(), {
    name: "Æon — Orbit",
    color: COLOR,
  });
  const decoded = decodeSignature(encodeSignature(source, COLOR));
  assert.ok(decoded);
  assert.equal(decoded.name, "Æon — Orbit");
});

test("signature: #ag=, ag= and a bare payload are all accepted", () => {
  const encoded = encodeSignature(sampleAgent(), COLOR);
  const explicit = signatureFragment(sampleAgent(), COLOR);
  assert.equal(explicit, `ag=${encoded}`);
  assert.ok(explicit.startsWith("ag="));
  assert.ok(decodeSignature(explicit));
  assert.ok(decodeSignature(`#${explicit}`));
  assert.ok(decodeSignature(encoded));
});

test("signature: a malformed payload is refused, never thrown", () => {
  const base = JSON.parse(JSON.stringify(canonicalSignature(sampleAgent(), COLOR)));
  assert.equal(decodeSignature(b64url({ ...base, v: 2 })), null);
  assert.equal(decodeSignature(b64url({ ...base, v: "1" })), null);
  assert.equal(decodeSignature(b64url({ ...base, formula: "sawtooth" })), null);
  assert.equal(decodeSignature(b64url({ ...base, color: "red" })), null);
  assert.equal(decodeSignature(b64url({ ...base, color: "#2EEAD8" })), null);
  assert.equal(decodeSignature(b64url({ ...base, name: 42 })), null);
  assert.equal(decodeSignature("not-base64!!"), null);
  assert.equal(decodeSignature(""), null);
  assert.equal(decodeSignature("#ag="), null);
  assert.equal(decodeSignature("ag="), null);
});

test("signature: non-object JSON is refused", () => {
  assert.equal(decodeSignature(b64url(42)), null);
  assert.equal(decodeSignature(b64url("signature")), null);
  assert.equal(decodeSignature(b64url(null)), null);
  assert.equal(decodeSignature(b64url([1, 2, 3])), null);
});

test("signature: the payload budget is 512 chars and is enforced", () => {
  assert.equal(SIGNATURE_BUDGET, 512);
  assert.ok(encodeSignature(sampleAgent(), COLOR).length <= SIGNATURE_BUDGET);
  const oversized = b64url({
    v: 1,
    name: "x".repeat(600),
    color: COLOR,
    formula: "fm",
    carrier: 2,
    modRatio: 2,
    modDepth: 1,
    fold: 0.5,
    detune: 0,
    symmetry: 0,
  });
  assert.ok(oversized.length > SIGNATURE_BUDGET);
  assert.equal(decodeSignature(oversized), null);
});

test("signature: a malformed colour is programmer error and throws", () => {
  const source = sampleAgent();
  assert.throws(() => canonicalSignature(source, "2eead8"));
  assert.throws(() => canonicalSignature(source, "#2EEAD8"));
  assert.throws(() => canonicalSignature(source, "#2eead"));
});

test("signature: the fragment reader pulls ag from a gw+ag hash", () => {
  assert.equal(readSignatureFragment("#gw=abc&ag=def"), "def");
  assert.equal(readSignatureFragment("gw=abc&ag=def"), "def");
  assert.equal(readSignatureFragment("#ag=def"), "def");
  assert.equal(readSignatureFragment("#gw=abc"), null);
  assert.equal(readSignatureFragment("#ag="), null);
  assert.equal(readSignatureFragment(""), null);
});
