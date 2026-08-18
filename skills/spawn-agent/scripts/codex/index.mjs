#!/usr/bin/env node
// scripts/agents/codex/index.mjs
//
// CLI entrypoint. Drives `codex app-server`'s JSON-RPC-over-stdio protocol
// to run Codex CLI subagent sessions (single-shot or multi-turn) out of
// process, with REAL approval prompts answered instead of being
// auto-denied. See README.md in this directory for the full "why", the
// subcommand reference, usage examples, stdout/stderr discipline,
// protocol-shape notes (confirmed vs. not), and how a Claude Code session
// should invoke this.
//
// Usage: node scripts/agents/codex/index.mjs <subcommand> [options]
// Subcommands: start | send | status | stop | run

import { KNOWN_SUBCOMMANDS, USAGE, parseArgs } from './cli.mjs';
import { args, setArgs, errorLog } from './logging.mjs';
import { cmdStart, cmdSend, cmdStatus, cmdStop, cmdRun } from './commands.mjs';

const subcommand = process.argv[2];

if (!subcommand || subcommand === '--help' || subcommand === '-h') {
  process.stderr.write(USAGE);
  process.exit(subcommand ? 0 : 1);
}

if (!KNOWN_SUBCOMMANDS.includes(subcommand)) {
  process.stderr.write(
    `Error: unknown subcommand "${subcommand}". Valid subcommands: ${KNOWN_SUBCOMMANDS.join(', ')}\n\n`,
  );
  process.stderr.write(USAGE);
  process.exit(1);
}

setArgs(parseArgs(process.argv.slice(3)));

if (args.help) {
  process.stderr.write(USAGE);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// main — subcommand dispatch
// ---------------------------------------------------------------------------

async function main() {
  switch (subcommand) {
    case 'start':
      return cmdStart();
    case 'send':
      return cmdSend();
    case 'status':
      return cmdStatus();
    case 'stop':
      return cmdStop();
    case 'run':
      return cmdRun();
    default:
      // Should not be reachable: KNOWN_SUBCOMMANDS was already validated above.
      process.stderr.write(`Internal error: unhandled subcommand "${subcommand}"\n`);
      process.exit(1);
  }
}

main().catch(async (error) => {
  errorLog('fatal failure', error);
  process.exit(1);
});
