#!/usr/bin/env node

import { buildProgram } from './program';
import { CliError } from '../output/errors';
import { errorEnvelope } from '../output/result';
import { renderEnvelope } from '../output/renderers';
import { reconcileProxyWithInstance } from '../domain/proxy-consistency';

/**
 * Commands that intentionally leave Whistle running. For these, exiting the CLI
 * is NOT the end of the session, so the proxy must be left alone.
 */
const COMMANDS_THAT_KEEP_SERVICE = new Set(['start', 'restart', 'serve', 'watch', 'set']);

function shouldReconcileOnExit(argv: string[]): boolean {
  const args = argv.slice(2);
  const words = args.filter((a) => !a.startsWith('-'));
  if (words.length === 0) return false;
  if (words.some((w) => COMMANDS_THAT_KEEP_SERVICE.has(w))) return false;
  return true;
}

async function main(argv: string[] = process.argv): Promise<void> {
  try {
    const program = buildProgram();
    await program.parseAsync(argv);
  } catch (err) {
    const format = 'json';
    const cliError = err instanceof CliError ? err : CliError.fromUnknown(err);
    const envelope = errorEnvelope('raw', 'cli', cliError, { effective: false });
    process.stderr.write(renderEnvelope(envelope, format));
    process.exitCode = 1;
  } finally {
    // Consistency guard: never leave the OS pointing at a Whistle proxy when no
    // Whistle service is actually running. A dangling proxy breaks every app on
    // the machine with "connection refused".
    if (shouldReconcileOnExit(argv)) {
      try {
        const res = await reconcileProxyWithInstance();
        if (res.changed) {
          process.stderr.write(
            `whistle-cli: system proxy released (${res.reason}); Whistle is not running.\n`,
          );
        }
      } catch (e) {
        // Best-effort: never mask the primary command result.
        const msg = e instanceof Error ? e.message : String(e);
        process.stderr.write(`whistle-cli: warning: failed to reconcile system proxy: ${msg}\n`);
      }
    }
  }
}

if (require.main === module) {
  main().catch(() => {
    process.exitCode = 1;
  });
}
