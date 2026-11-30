// The walkthrough has one source, walkthrough/standalone.html. The build serves a copy of it at /walkthrough/.
import { copyFileSync, mkdirSync } from "node:fs";
mkdirSync(new URL("../public/walkthrough/", import.meta.url), { recursive: true });
copyFileSync(new URL("../walkthrough/standalone.html", import.meta.url), new URL("../public/walkthrough/index.html", import.meta.url));
