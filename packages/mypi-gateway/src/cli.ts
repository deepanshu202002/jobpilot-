#!/usr/bin/env node
import { loadHardenedGatewayConfig, startHardenedGateway } from './gateway.js';
import { runHardenedStartupSelfCheck } from './pi-runner.js';

async function main() {
  const command = process.argv[2] ?? 'run';

  if (command === 'self-check') {
    const config = loadHardenedGatewayConfig();
    const res = await runHardenedStartupSelfCheck({
      workspaceDir: config.workspaceDir,
      piBin: config.piBin,
      allowedTools: config.allowedTools ?? [],
      jobpilotApiUrl: config.jobpilotApiUrl,
      jobpilotToken: config.jobpilotToken,
    });
    process.stdout.write(
      `${JSON.stringify({
        ok: res.ok,
        workspaceDir: config.workspaceDir,
        registeredTools: res.registeredTools,
        activeTools: res.activeTools,
      })}\n`,
    );
    return;
  }

  if (command !== 'run') {
    console.error(`Unknown command: ${command}. Usage: jobpilot-mypi-gateway [run|self-check]`);
    process.exit(2);
  }

  const config = loadHardenedGatewayConfig();
  const gateway = await startHardenedGateway(config);
  process.stdout.write(`Hardened MyPiAgent gateway ready: ${gateway.publicUrl}\n`);
  if (gateway.bridgeUrl) {
    process.stdout.write(`Loopback dashboard bridge ready: ${gateway.bridgeUrl}\n`);
  }

  let exiting = false;
  const stop = async () => {
    if (exiting) return;
    exiting = true;
    await gateway.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());

  gateway.failed.catch(async (err) => {
    console.error(err instanceof Error ? err.message : String(err));
    await gateway.close().catch(() => undefined);
    process.exit(1);
  });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
