// Runs after every npm run build. A standalone build is copied to other machines, so nothing private may be in it.
import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

const folder = path.join(".next", "standalone");
const PRIVATE = [".data", ".cache", "JOBLINE_DEMO", "secret"];

function* privateIn(at) {
  for (const entry of readdirSync(at, { withFileTypes: true })) {
    const item = path.join(at, entry.name);
    if (PRIVATE.includes(entry.name)) yield item;
    else if (entry.isDirectory() && entry.name !== "node_modules") yield* privateIn(item);
  }
}

if (existsSync(folder)) {
  // Next.js copies these on purpose. The host sets its own values, and these may hold the secret of this computer.
  for (const name of readdirSync(folder)) if (name.startsWith(".env")) rmSync(path.join(folder, name));
  const found = [...privateIn(folder)];
  if (found.length) {
    console.error(`The standalone build holds private files and must not be used:\n${found.slice(0, 10).join("\n")}`);
    process.exit(1);
  }
}
