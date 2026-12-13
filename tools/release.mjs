import { buildRelease } from "./package-lib.mjs";
const args = process.argv.slice(2);
const value = name => { const index = args.indexOf(name); if (index < 0) return undefined; if (!args[index + 1] || args[index + 1].startsWith("--")) throw new Error(`${name} needs a value`); return args[index + 1]; };
for (const arg of args.filter(arg => arg.startsWith("--"))) if (!["--repo", "--out", "--source"].includes(arg)) throw new Error(`Unknown option: ${arg}`);
const result = await buildRelease({ repository: value("--repo") ?? process.env.GITHUB_REPOSITORY,
  tag: process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : undefined,
  output: value("--out"), sourceArchive: args.includes("--source") });
console.log(JSON.stringify(result, null, 2));
