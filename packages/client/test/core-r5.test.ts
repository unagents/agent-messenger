/**
 * core stage 2, review R5 fixes (design 形108 (1)〜(3)): a start that fails (STREAM_LOST, BROKER_TOO_OLD) stops the
 * re-resolve it began before that sends /register; a /register answered after the resolution went stale is taken back
 * without touching the id the session holds; undoStart and a late /register leave no id behind. Fake broker client.
 */
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { createMessengerClient, loadConfig } from "../../core/src/index.js";

const noLog = () => {};
const cfgEnv = { AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: "1", AGENT_MESSENGER_DISCOVERY: "off" };
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 5000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await tick(10);
  }
}

/** /events: "hold" keeps every connection open (released by `answerOld`), "unknown" answers 404 unknown peer */
async function eventsServer(mode: "hold" | "unknown") {
  const held: Socket[] = [];
  const reply = (s: Socket, body: string) =>
    s.end(`HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
  const server = createServer((s) => {
    s.on("error", () => {});
    s.once("data", () => {
      if (mode === "unknown") reply(s, '{"error":"unknown peer"}');
      else held.push(s);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    held,
    /** a 200 that is not an event stream: an old broker (BROKER_TOO_OLD) */
    answerOld: () => held.splice(0).forEach((s) => s.end("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")),
    close: () => {
      held.splice(0).forEach((s) => s.destroy());
      return new Promise<void>((r) => server.close(() => r()));
    },
  };
}

function fakeBroker(url: string, answer: (route: string, body: unknown) => unknown) {
  const calls: { route: string; body: unknown }[] = [];
  let gateArmed = false;
  let gateTaken = false;
  let releaseGate: () => void = () => {};
  return {
    calls,
    setUrl: () => {},
    getUrl: () => url,
    /** the next health() after arm() waits until release() (the re-resolve's ensureBroker) */
    arm: () => {
      gateArmed = true;
    },
    gated: () => gateTaken,
    release: () => releaseGate(),
    health: async () => {
      if (gateArmed && !gateTaken) {
        gateTaken = true;
        await new Promise<void>((r) => (releaseGate = r));
      }
      return { status: "ok", features: ["events"] };
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    post: (async (route: string, body: unknown) => {
      calls.push({ route, body });
      return answer(route, body);
    }) as any,
  };
}

const client = (b: ReturnType<typeof fakeBroker>, keepaliveTimeoutMs: number, log: (m: string) => void = noLog) =>
  createMessengerClient({
    env: cfgEnv,
    log,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    brokerClient: b as any,
    config: loadConfig(cfgEnv),
    startup: {},
    streamTiming: { keepaliveTimeoutMs, reconnectMinMs: 60_000, reconnectMaxMs: 60_000 },
  });

/**
 * The hello wait (keepalive timeout) of a start that ends in STREAM_LOST. The steps before it (registered, the
 * re-resolve at its gate / its /register sent) must come first: a wide margin keeps a loaded host from failing early.
 */
const HELLO_MS = 2000;

const routes = (b: ReturnType<typeof fakeBroker>) => b.calls.map((c) => `${c.route}:${(c.body as { id?: string }).id ?? ""}`);

describe("形108 (1): a failed start stops the re-resolve it began, before its /register", () => {
  for (const code of ["STREAM_LOST", "BROKER_TOO_OLD"] as const) {
    it(`${code} in the hello wait: no /register after the failure`, async () => {
      const srv = await eventsServer("hold");
      let n = 0;
      const b = fakeBroker(srv.url, (route) => {
        if (route === "/register") return { id: `id${++n}` };
        // a protocol call the broker answers `unknown peer`: starts a re-resolve inside the start
        if (route === "/unset-protocol") return { ok: false, error: "unknown peer" };
        return { ok: true };
      });
      const c = client(b, code === "STREAM_LOST" ? HELLO_MS : 5000);
      try {
        const p = c.connect();
        p.catch(() => {});
        await until(() => n === 1 && srv.held.length === 1); // registered, the stream waits for hello
        b.arm();
        const u = c.unsetProtocol();
        u.catch(() => {});
        await until(() => b.gated()); // the re-resolve sits in ensureBroker
        if (code === "BROKER_TOO_OLD") {
          srv.answerOld(); // the stream finds an old broker: the start fails
        }
        await expect(p).rejects.toMatchObject({ code });
        const failedAt = b.calls.length;
        b.release();
        await tick(200);
        expect(b.calls.slice(failedAt).filter((x) => x.route === "/register")).toHaveLength(0);
        expect(n).toBe(1);
        expect(routes(b).filter((r) => r.startsWith("/register") || r.startsWith("/unregister"))).toEqual(["/register:", "/unregister:id1"]);
        expect(c.peer.id).toBe(null);
      } finally {
        b.release();
        await c.close();
        await srv.close();
      }
    });
  }
});

describe("形108 (1): a re-resolve queued behind setName keeps the start's signal", () => {
  it("asked for in the hello wait, waiting behind a NAME_PENDING setName: no /register or /set-name after the failed start (形111)", async () => {
    const srv = await eventsServer("hold");
    let n = 0;
    let pending = true;
    const b = fakeBroker(srv.url, (route) => {
      if (route === "/register") return { id: `id${++n}` };
      if (route === "/set-name") {
        return pending ? { ok: false, code: "NAME_PENDING", error: "NAME_PENDING: held", retry_after_ms: 20 } : { ok: true };
      }
      // a protocol call the broker answers `unknown peer`: asks for a re-resolve inside the start
      if (route === "/unset-protocol") return { ok: false, error: "unknown peer" };
      return { ok: true };
    });
    const c = client(b, 60_000);
    const name0 = c.peer.name;
    try {
      const p = c.connect();
      p.catch(() => {});
      await until(() => n === 1 && srv.held.length === 1); // registered, the stream waits for hello
      const s = c.setName("x"); // holds the serial turn in its NAME_PENDING wait
      s.catch(() => {});
      await until(() => routes(b).includes("/set-name:id1"));
      const u = c.unsetProtocol();
      u.catch(() => {});
      await until(() => routes(b).includes("/unset-protocol:id1"));
      await tick(50); // the re-resolve now waits for its turn behind setName
      srv.answerOld(); // the start fails (BROKER_TOO_OLD) while the re-resolve waits
      await expect(p).rejects.toMatchObject({ code: "BROKER_TOO_OLD" });
      expect(routes(b)).toContain("/unregister:id1"); // undoStart
      // 形111: the failed start stops setName's NAME_PENDING wait too, with the start's code
      await expect(s).rejects.toMatchObject({ code: "BROKER_TOO_OLD" });
      const setNames = routes(b).filter((r) => r.startsWith("/set-name")).length;
      pending = false; // a retry now would be answered ok: none may go out
      // the re-resolve was asked for and waited its turn: it left without registering, so the call finds no id
      await expect(u).rejects.toMatchObject({ code: "NOT_CONNECTED", message: "NOT_CONNECTED: not registered with the broker yet" });
      await tick(200);
      expect(n).toBe(1);
      expect(routes(b).filter((r) => r.startsWith("/register"))).toEqual(["/register:"]);
      expect(routes(b).filter((r) => r.startsWith("/set-name")).length).toBe(setNames);
      expect(c.peer.id).toBe(null);
      expect(c.peer.name).toBe(name0);
    } finally {
      pending = false;
      await c.close();
      await srv.close();
    }
  });

  it("a /set-name on the way when the start fails: its takeover is taken back, setName ends with the start's code (形111)", async () => {
    const srv = await eventsServer("hold");
    let answerSetName: (v: unknown) => void = () => {};
    const b = fakeBroker(srv.url, (route) => {
      if (route === "/register") return { id: "id1" };
      if (route === "/set-name") return new Promise((r) => (answerSetName = r));
      return { ok: true };
    });
    const c = client(b, 60_000);
    const name0 = c.peer.name;
    try {
      const p = c.connect();
      p.catch(() => {});
      await until(() => routes(b).includes("/register:") && srv.held.length === 1);
      const s = c.setName("x");
      s.catch(() => {});
      await until(() => routes(b).includes("/set-name:id1"));
      srv.answerOld(); // the start fails while the /set-name is on the way
      await expect(p).rejects.toMatchObject({ code: "BROKER_TOO_OLD" });
      answerSetName({ ok: true, id: "id9" }); // the takeover went through at the broker
      await expect(s).rejects.toMatchObject({ code: "BROKER_TOO_OLD" });
      expect(routes(b)).toContain("/unregister:id9");
      expect(c.peer.id).toBe(null);
      expect(c.peer.name).toBe(name0);
    } finally {
      await c.close();
      await srv.close();
    }
  });

  for (const answer of [{ ok: true }, { ok: true, id: "id9" }] as const) {
    it(`failed start, then close(), then the /set-name answer (${"id" in answer ? "takeover" : "no id"}): a closed client keeps its name (F3 判断 1)`, async () => {
      const srv = await eventsServer("hold");
      let answerSetName: (v: unknown) => void = () => {};
      const b = fakeBroker(srv.url, (route) => {
        if (route === "/register") return { id: "id1" };
        if (route === "/set-name") return new Promise((r) => (answerSetName = r));
        return { ok: true };
      });
      const c = client(b, 60_000);
      const name0 = c.peer.name;
      let closing: Promise<void> | null = null;
      try {
        const p = c.connect();
        p.catch(() => {});
        await until(() => routes(b).includes("/register:") && srv.held.length === 1);
        const s = c.setName("x");
        s.catch(() => {});
        await until(() => routes(b).includes("/set-name:id1"));
        srv.answerOld(); // the start fails while the /set-name is on the way
        await expect(p).rejects.toMatchObject({ code: "BROKER_TOO_OLD" });
        closing = c.close();
        answerSetName(answer); // answered after close()
        await expect(s).rejects.toBeTruthy();
        await closing;
        expect(c.peer.name).toBe(name0);
        expect(c.peer.id).toBe(null);
        if ("id" in answer) expect(routes(b)).toContain("/unregister:id9");
      } finally {
        await (closing ?? c.close());
        await srv.close();
      }
    });
  }
});

describe("形108 (2): a /register answered after the resolution went stale is taken back", () => {
  it("a new connect registered meanwhile: the late id is unregistered, the new connect's id stays", async () => {
    const srv = await eventsServer("unknown");
    let n = 0;
    let answerLate: (v: unknown) => void = () => {};
    const later: ((v: unknown) => void)[] = [];
    const b = fakeBroker(srv.url, (route) => {
      if (route !== "/register") return { ok: true };
      n++;
      if (n === 2) return new Promise((r) => (answerLate = r)); // the re-resolve's /register
      if (n >= 4) return new Promise((r) => later.push(r)); // later re-resolves wait: peer.id moves only by the late answer
      return { id: n === 1 ? "a" : "c" };
    });
    const c = client(b, HELLO_MS);
    try {
      const p = c.connect();
      p.catch(() => {});
      await until(() => n === 2);
      await expect(p).rejects.toMatchObject({ code: "STREAM_LOST" });
      const p2 = c.connect(); // a newer resolution (resolveGen) and registration
      p2.catch(() => {});
      await until(() => n === 3 && c.peer.id === "c");
      answerLate({ id: "b" });
      await until(() => routes(b).includes("/unregister:b"));
      expect(c.peer.id).toBe("c");
      expect(routes(b)).not.toContain("/unregister:c");
    } finally {
      answerLate({ id: "b" });
      later.forEach((r) => r({ id: "d" }));
      setTimeout(() => later.forEach((r) => r({ id: "d" })), 50);
      await c.close();
      await srv.close();
    }
  });
});

describe("形108 (3): undoStart, then the re-resolve's /register: no id is left at the broker", () => {
  it("the late answer gives back the start's id: it is unregistered after the answer", async () => {
    const srv = await eventsServer("unknown");
    let n = 0;
    let answerLate: (v: unknown) => void = () => {};
    const b = fakeBroker(srv.url, (route) => {
      if (route !== "/register") return { ok: true };
      if (++n === 1) return { id: "a" };
      return new Promise((r) => (answerLate = r));
    });
    const c = client(b, HELLO_MS);
    try {
      const p = c.connect();
      p.catch(() => {});
      await until(() => n === 2);
      await expect(p).rejects.toMatchObject({ code: "STREAM_LOST" });
      const undone = routes(b).lastIndexOf("/unregister:a");
      expect(undone).toBeGreaterThan(-1); // undoStart came first
      answerLate({ id: "a" }); // the broker hands the same id out again
      await until(() => routes(b).lastIndexOf("/unregister:a") > undone);
      expect(c.peer.id).toBe(null);
    } finally {
      answerLate({ id: "a" });
      await c.close();
      await srv.close();
    }
  });

  it("the late answer is a new id: it is unregistered too", async () => {
    const srv = await eventsServer("unknown");
    let n = 0;
    let answerLate: (v: unknown) => void = () => {};
    const b = fakeBroker(srv.url, (route) => {
      if (route !== "/register") return { ok: true };
      if (++n === 1) return { id: "a" };
      return new Promise((r) => (answerLate = r));
    });
    const logs: string[] = [];
    const c = client(b, HELLO_MS, (m) => logs.push(m));
    try {
      const p = c.connect();
      p.catch(() => {});
      await until(() => n === 2);
      await expect(p).rejects.toMatchObject({ code: "STREAM_LOST" });
      answerLate({ id: "b" });
      await until(() => routes(b).includes("/unregister:b"));
      const r = routes(b);
      expect(r.indexOf("/unregister:a")).toBeLessThan(r.indexOf("/unregister:b"));
      expect(c.peer.id).toBe(null);
      expect(logs).toContain("Registered as peer a"); // the start's own
      expect(logs).not.toContain("Registered as peer b"); // taken back: never the session's
    } finally {
      answerLate({ id: "b" });
      await c.close();
      await srv.close();
    }
  });
});
