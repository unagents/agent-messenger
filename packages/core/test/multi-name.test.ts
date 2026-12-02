/** Form 120 (1): the registration pid of the option `instanceId` (the real-broker test is client/test/multi-name-real.test.ts). */
import { describe, expect, it } from "vitest";
import { createPeerState, MAX_INSTANCE_ID, registrationPid } from "../src/peer.js";

describe("form 120 (1) instanceId", () => {
  it("is the pid plus a 6-digit fraction: never a real pid, the integer part is the process's", () => {
    expect(registrationPid(2, 1234)).toBe(1234.000002);
    expect(registrationPid(MAX_INSTANCE_ID, 1234)).toBe(1234.999999);
    expect(Math.trunc(registrationPid(1))).toBe(process.pid);
    expect(Number.isInteger(registrationPid(1))).toBe(false);
    // no float noise for small pids and large ids (review)
    expect(String(registrationPid(3691, 1))).toBe("1.003691");
    expect(String(registrationPid(251576, 1234))).toBe("1234.251576");
  });
  it("refuses what is not an integer from 1 to 999999", () => {
    for (const v of [0, -1, 1.5, MAX_INSTANCE_ID + 1, Number.NaN]) expect(() => registrationPid(v)).toThrow(RangeError);
  });
  it("without instanceId the peer has no pid of its own (registers with process.pid, as before)", () => {
    expect("pid" in createPeerState({ name: "a" })).toBe(false);
    expect(createPeerState({ name: "a", instanceId: 3 }).pid).toBe(process.pid + 3 / 1_000_000);
  });
});
