import type { LoggerService } from '@nestjs/common';
import { pino, type Logger } from 'pino';
import type { AppConfig } from '../config/app-config.ts';

/** Paths that must never reach logs (spec §6). */
export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
];

/** SQL/validation errors may embed parameters, credentials and customer data. */
export function safeErrorLog(error: unknown): { kind: string } {
  return { kind: error instanceof Error ? 'Error' : 'ThrownValue' };
}

export function createLogger(config: Pick<AppConfig, 'logLevel' | 'logPretty'>): Logger {
  return pino({
    level: config.logLevel,
    base: { service: 'erp-api' },
    serializers: {
      err: safeErrorLog,
      req: (req: { method: string; url: string }) => ({
        method: req.method,
        url: req.url.split('?')[0],
      }),
    },
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    ...(config.logPretty ? { transport: { target: 'pino-pretty' } } : {}),
  });
}

/** Routes Nest framework logs into the same structured pino stream as Fastify request logs. */
export class PinoNestLogger implements LoggerService {
  constructor(private readonly logger: Logger) {}

  private write(
    level: 'info' | 'error' | 'warn' | 'debug' | 'trace' | 'fatal',
    message: unknown,
    rest: unknown[],
  ) {
    const candidate = rest.at(-1);
    const context =
      typeof candidate === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(candidate)
        ? candidate
        : undefined;
    const target = context ? this.logger.child({ context }) : this.logger;
    if (message instanceof Error) target[level]({ err: message }, 'Framework error');
    else if (typeof message === 'object' && message !== null) target[level](message);
    else target[level](String(message));
  }

  log(message: unknown, ...rest: unknown[]) {
    this.write('info', message, rest);
  }
  error(message: unknown, ...rest: unknown[]) {
    this.write('error', message, rest);
  }
  warn(message: unknown, ...rest: unknown[]) {
    this.write('warn', message, rest);
  }
  debug(message: unknown, ...rest: unknown[]) {
    this.write('debug', message, rest);
  }
  verbose(message: unknown, ...rest: unknown[]) {
    this.write('trace', message, rest);
  }
  fatal(message: unknown, ...rest: unknown[]) {
    this.write('fatal', message, rest);
  }
}
