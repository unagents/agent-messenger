/** Form 120 (1): the registration pid of the option `instanceId` (the real-broker test is client/test/multi-name-real.test.ts). */
import { describe, expect, it } from "vitest";
import { createPeerState, INSTANCE_PID_STEP, MAX_INSTANCE_ID, registrationPid } from "../src/peer.js";

describe("form 120 (1) instanceId", () => {
  it("is the integer pid + instanceId × 10,000,000: above every real pid, pid % 10,000,000 is the process's", () => {
    expect(INSTANCE_PID_STEP).toBe(10_000_000);
    expect(registrationPid(2, 1234)).toBe(20_001_234);
    expect(Number.isInteger(registrationPid(1))).toBe(true);
    expect(registrationPid(1) % INSTANCE_PID_STEP).toBe(process.pid);
    // the largest id with the largest Linux pid still fits a u32 (bantou's desktop reads the pid as u32)
    expect(registrationPid(MAX_INSTANCE_ID, 4_194_304)).toBe(4_004_194_304);
    expect(registrationPid(MAX_INSTANCE_ID, 4_194_304)).toBeLessThanOrEqual(4_294_967_295);
  });
  it("accepts 1 and 400, refuses what is not an integer from 1 to 400", () => {
    expect(MAX_INSTANCE_ID).toBe(400);
    expect(registrationPid(1, 7)).toBe(10_000_007);
    expect(registrationPid(400, 7)).toBe(4_000_000_007);
    for (const v of [0, -1, 1.5, 401, Number.NaN]) expect(() => registrationPid(v)).toThrow(RangeError);
  });
  it("without instanceId the peer has no pid of its own (registers with process.pid, as before)", () => {
    expect("pid" in createPeerState({ name: "a" })).toBe(false);
    expect(createPeerState({ name: "a", instanceId: 3 }).pid).toBe(process.pid + 3 * 10_000_000);
  });
});
