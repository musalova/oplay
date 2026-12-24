// Tipi per scripts/cdp.mjs (importato dai test vitest; gli script .mjs
// restano JS puro). Superficie volutamente larga: e' un helper da audit.
export const sleep: (ms: number) => Promise<void>;
export function freePort(): Promise<number>;
export interface Checker {
  check(name: string, ok: unknown, extra?: string): boolean;
  pass(name: string, extra?: string): boolean;
  fail(name: string, extra?: string): boolean;
  readonly passed: number;
  readonly failed: number;
  readonly failures: number;
  readonly ok: boolean;
  summary(label?: string): boolean;
}
export function createChecker(): Checker;
export function selectorExpression(selector: string): string;
export function textExpression(text: string): string;
export function waitForEv(
  ev: (expression: string) => Promise<unknown>,
  expression: string,
  opts?: { timeoutMs?: number; intervalMs?: number },
): Promise<boolean>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CdpClient = any;
export function createCdpClient(ws: unknown, page?: unknown, opts?: { defaultTimeoutMs?: number }): CdpClient;
export function connectCdp(opts?: Record<string, unknown>): Promise<CdpClient>;
export function launchElectron(opts?: Record<string, unknown>): Promise<CdpClient>;
export function launchChrome(opts?: Record<string, unknown>): Promise<CdpClient>;
export function withDebugFlag(url: string): string;
