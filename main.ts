// Entry point: crowd-gated momentum ladder (see strategy.ts for the design
// and the sweep that chose its parameters). Deterministic, no I/O of its own:
// the vendored shim speaks the replay protocol on stdin/stdout.
import { runBot } from './vendor/makefun-bot.ts';
import { CrowdLadderBot, DEFAULT_PARAMS } from './strategy.ts';

const bot = new CrowdLadderBot(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => bot.decide(state, batch),
});
