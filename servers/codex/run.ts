import { command } from "./commands.ts";
import { owner } from "./state.ts";

export { command } from "./commands.ts";

if (import.meta.main) {
  try {
    const o = owner(process.cwd(), process.env.CODEX_SESSION_ID, process.env.CODEX_THREAD_ID);
    console.log(JSON.stringify(await command(o, Bun.argv.slice(2))));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
