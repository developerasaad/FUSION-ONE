// Copyright (c) 2026 developerasaad
// All rights reserved.

// Minimal ambient declarations for the Bun runtime pieces this tool uses at
// dev/type-check time (the repository has no bun-types package). Runtime
// types otherwise come from the repository's @types/node (fetch, Response,
// node:* modules); Bun itself needs no types to run.

interface ImportMeta {
  /** True when this module is the entry point Bun executed directly. */
  readonly main?: boolean;
}

// Only the bun:test surface index.test.ts uses (the Bun runner provides the
// real implementation at run time).
declare module "bun:test" {
  export function describe(name: string, fn: () => void): void;
  export function test(name: string, fn: () => void | Promise<void>): void;
  export function beforeAll(fn: () => void | Promise<void>): void;
  export function afterAll(fn: () => void | Promise<void>): void;
  export interface Expect {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toHaveLength(length: number): void;
    toMatch(pattern: RegExp | string): void;
    toBeGreaterThan(n: number): void;
    toBeGreaterThanOrEqual(n: number): void;
    toBeUndefined(): void;
    readonly not: Expect;
  }
  export function expect(actual: unknown): Expect;
}
