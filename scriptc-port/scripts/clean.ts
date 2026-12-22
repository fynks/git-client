// Remove everything the build creates. Dependencies and benchmark results stay.
import { rmSync } from "node:fs";
import { CACHE, DIST, GENERATED, RELEASE } from "./paths.ts";

for (const dir of [DIST, GENERATED, RELEASE, CACHE])
  rmSync(dir, { recursive: true, force: true });
