import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { compilePrograms, commission, openLedger, signer } from "../src/attribution.mjs";
import input from "../examples/programs.json" with { type: "json" };

test("referral signatures, fixed-point commission and single-order receipts", () => {
  const magic = "fixture-affiliates-private-signing-key";
  const now = () => 11000;
  const program = compilePrograms(input).get("workshop-partner");
  assert.throws(() => compilePrograms({ ...input, programs: [{ ...input.programs[0], destination: "//remote.example" }] }), /Invalid/u);
  const reader = signer(magic, now);
  const token = reader.issue(program);
  const attributed = reader.open(token);
  const result = { order_id: randomUUID(), status: "paid", currency: "USD", eligible_minor: 1499, placed: 11000 };
  const receipt = commission(program, result, attributed, now);
  assert.equal(receipt.commission_minor, 119);
  const [value, mac] = token.split(".");
  assert.throws(() => reader.open(value + "." + (mac[0] === "A" ? "B" : "A") + mac.slice(1)), /verified/u);
  assert.throws(() => commission(program, { ...result, status: "held" }, attributed, now), /paid conversion/u);
  const ledger = openLedger(":memory:");
  try {
    assert.equal(ledger.record(receipt, attributed.ref_hash, now()).reused, false);
    assert.equal(ledger.record(receipt, attributed.ref_hash, now()).reused, true);
    assert.throws(() => ledger.existing(receipt.order_id, "other-receipt"), /different/u);
    assert.equal(ledger.report(0, 20000).totals[0].commission_minor, 119);
  } finally { ledger.close(); }
});

test("commission reports make incomplete pages visible and allow continuation", () => {
  const ledger = openLedger(":memory:");
  try {
    for (let index = 0; index < 201; index += 1) {
      ledger.record({ order_id: randomUUID(), affiliate: "partner-" + String(index).padStart(3, "0"), currency: "USD",
        commission_minor: 1 }, "fixture-referral", 1000);
    }
    const first = ledger.report(0, 2000);
    assert.equal(first.totals.length, 200);
    assert.equal(first.truncated, true);
    assert.equal(first.next_offset, 200);
    const next = ledger.report(0, 2000, first.next_offset);
    assert.equal(next.totals[0].affiliate, "partner-200");
    assert.equal(next.truncated, false);
    assert.equal(next.next_offset, null);
    const filtered = ledger.report(0, 2000, 0, "partner-200");
    assert.deepEqual(filtered.totals.map(row => row.affiliate), ["partner-200"]);
    assert.equal(filtered.next_offset, null);
    assert.throws(() => ledger.report(0, 2000, 0, "Not a partner key"), { status: 400 });
  } finally { ledger.close(); }
});
