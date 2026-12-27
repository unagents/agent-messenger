import { fileURLToPath } from "node:url";
import { defineBuildConfig } from "unbuild";

export default defineBuildConfig({
  entries: ["src/index", "src/main", "src/web", "src/tools/index"],
  declaration: true,
  clean: true,
  // protocol and core are build-time only dependencies: their code and types are
  // bundled from source so the published client has zero runtime dependencies
  // (and the node build does not depend on packages/protocol/dist or packages/core/dist).
  alias: {
    "@unagents/messenger-protocol": fileURLToPath(new URL("../protocol/src/index.ts", import.meta.url)),
    "@unagents/messenger-core/channel": fileURLToPath(new URL("../core/src/channel.ts", import.meta.url)),
    "@unagents/messenger-core/tools": fileURLToPath(new URL("../core/src/tools/index.ts", import.meta.url)),
    "@unagents/messenger-core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)),
  },
  rollup: {
    emitCJS: false,
    inlineDependencies: ["@unagents/messenger-protocol", "@unagents/messenger-core"],
  },
});
