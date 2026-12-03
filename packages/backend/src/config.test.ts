import { describe, expect, it } from 'vitest';
import { DEFAULT_CORS_ORIGIN, parseCorsOrigins, parseTrustProxy } from './config.js';

describe('parseCorsOrigins', () => {
  it('falls back to the local dev origin when unset or blank', () => {
    expect(parseCorsOrigins(undefined)).toEqual([DEFAULT_CORS_ORIGIN]);
    expect(parseCorsOrigins('')).toEqual([DEFAULT_CORS_ORIGIN]);
    expect(parseCorsOrigins(' ,  , ')).toEqual([DEFAULT_CORS_ORIGIN]);
  });

  it('parses a single origin and strips trailing slashes', () => {
    expect(parseCorsOrigins('https://poker.example.com/')).toEqual(['https://poker.example.com']);
  });

  it('parses a comma-separated list, trimming whitespace and skipping empties', () => {
    expect(
      parseCorsOrigins(' https://poker.example.com/ , https://preview.vercel.app , '),
    ).toEqual(['https://poker.example.com', 'https://preview.vercel.app']);
  });
});

describe('parseTrustProxy', () => {
  it('returns false when unset, empty, zero, false, or invalid', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('0')).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('-1')).toBe(false);
    expect(parseTrustProxy('yes')).toBe(false);
  });

  it('maps true and positive integers to hop counts', () => {
    expect(parseTrustProxy('true')).toBe(1);
    expect(parseTrustProxy(' TRUE ')).toBe(1);
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('2')).toBe(2);
  });
});
