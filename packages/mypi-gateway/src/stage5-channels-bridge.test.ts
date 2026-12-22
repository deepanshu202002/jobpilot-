import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HardenedGatewayRuntime,
  createHardenedBridgeHandler,
  createRedactedLogger,
} from './index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Stage 5: Authenticated Loopback Bridge for Single MyPiAgent', () => {
  it('routes dashboard turns through the same HardenedGatewayRuntime and rejects unauthorized callers', async () => {
    const homeDir = makeTempDir('mypi-s5-home-');
    const wsDir = makeTempDir('mypi-s5-ws-');
    const sessionFiles: string[] = [];
    const turnRunner = vi.fn(async ({ sessionFile, message }) => {
      sessionFiles.push(sessionFile);
      return `MyPiAgent reply: ${message}`;
    });

    const runtime = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir: wsDir,
        identity: 'testagent',
        allowedSenders: ['+15551234567'],
      },
      {
        turnRunner,
        replySender: async () => {},
        logger: createRedactedLogger(() => {}),
      },
    );

    const bridgeToken = 'bridge_secret_token_32chars_min!';
    const server = createServer(
      createHardenedBridgeHandler({
        bridgeToken,
        runtime,
      }),
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Unauthenticated request fails closed with 401
      const unauth = await fetch(`${baseUrl}/bridge/turn`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'dashboard', message: 'hello' }),
      });
      expect(unauth.status).toBe(401);
      expect(turnRunner).not.toHaveBeenCalled();

      // Authenticated dashboard turn succeeds using locked-down runtime
      const okRes = await fetch(`${baseUrl}/bridge/turn`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${bridgeToken}`,
        },
        body: JSON.stringify({ sessionId: 'dashboard', message: 'find ai jobs' }),
      });
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toEqual({ reply: 'MyPiAgent reply: find ai jobs' });
      expect(turnRunner).toHaveBeenCalledTimes(1);

      // Reset rotates dashboard session file
      const resetRes = await fetch(`${baseUrl}/bridge/reset`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${bridgeToken}`,
        },
        body: JSON.stringify({ sessionId: 'dashboard' }),
      });
      expect(resetRes.status).toBe(200);

      await fetch(`${baseUrl}/bridge/turn`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${bridgeToken}`,
        },
        body: JSON.stringify({ sessionId: 'dashboard', message: 'status' }),
      });
      expect(sessionFiles).toHaveLength(2);
      expect(sessionFiles[0]).not.toBe(sessionFiles[1]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.close();
    }
  });
});
