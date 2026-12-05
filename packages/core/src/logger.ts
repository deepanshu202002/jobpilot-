import fs from 'node:fs';
import path from 'node:path';
import pino, { type Logger } from 'pino';

export interface LoggerOptions {
  level?: string;
  logsDir?: string;
  pretty?: boolean;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const level = options.level ?? 'info';
  const streams: pino.StreamEntry[] = [{ stream: process.stdout }];

  if (options.logsDir) {
    fs.mkdirSync(options.logsDir, { recursive: true });
    const logFile = path.join(options.logsDir, 'jobpilot.log');
    streams.push({ stream: fs.createWriteStream(logFile, { flags: 'a' }) });
  }

  return pino(
    {
      level,
      redact: {
        paths: [
          'apiKey',
          '*.apiKey',
          'token',
          '*.token',
          'password',
          '*.password',
          'passcode',
          '*.passcode',
          'otp',
          '*.otp',
          'req.headers.authorization',
          'req.headers.cookie',
        ],
        censor: '[REDACTED]',
      },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    pino.multistream(streams),
  );
}
