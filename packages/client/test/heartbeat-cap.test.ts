/** Design 形87: the heartbeat interval set by env is capped at 15 s, with one warning per process. */
import { afterEach, expect, it, vi } from "vitest";
import { HEARTBEAT_INTERVAL_MAX_MS, loadConfig } from "../../core/src/config.js";

afterEach(() => vi.restoreAllMocks());

it("caps the env heartbeat interval at 15 s and warns once", () => {
  const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  expect(HEARTBEAT_INTERVAL_MAX_MS).toBe(15_000);
  expect(loadConfig({ AGENT_MESSENGER_HEARTBEAT_MS: "300" }).heartbeatIntervalMs).toBe(300);
  expect(loadConfig({ AGENT_MESSENGER_HEARTBEAT_MS: "15000" }).heartbeatIntervalMs).toBe(15_000);
  expect(write).not.toHaveBeenCalled();
  expect(loadConfig({ AGENT_MESSENGER_HEARTBEAT_MS: "22000" }).heartbeatIntervalMs).toBe(15_000);
  expect(loadConfig({ AGENT_MESSENGER_HEARTBEAT_MS: "60000" }).heartbeatIntervalMs).toBe(15_000);
  expect(write).toHaveBeenCalledTimes(1);
});
