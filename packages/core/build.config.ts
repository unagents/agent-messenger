import { fileURLToPath } from "node:url";
import { defineBuildConfig } from "unbuild";

export default defineBuildConfig({
  entries: ["src/index", "src/tools/index", "src/channel"],
  declaration: true,
  clean: true,
  // protocol is a build-time only dependency (same as the client): its constants and
  // types are bundled from source so the published core has zero runtime dependencies.
  alias: {
    "@unagents/messenger-protocol": fileURLToPath(new URL("../protocol/src/index.ts", import.meta.url)),
  },
  rollup: {
    emitCJS: false,
    inlineDependencies: ["@unagents/messenger-protocol"],
  },
});
