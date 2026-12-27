/** Design 形97 (5): the 形87 warning goes to the log passed in, not stderr. */
import { afterEach, expect, it, vi } from "vitest";
import { loadConfig } from "../../core/src/config.js";

afterEach(() => vi.restoreAllMocks());

it("warns through the passed log instead of stderr", () => {
  const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const log = vi.fn();
  expect(loadConfig({ AGENT_MESSENGER_HEARTBEAT_MS: "22000" }, log).heartbeatIntervalMs).toBe(15_000);
  expect(log).toHaveBeenCalledTimes(1);
  expect(log.mock.calls[0]![0]).toMatch(/heartbeat interval 22000 ms/);
  expect(write).not.toHaveBeenCalled();
});
