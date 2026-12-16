import { describe, expect, it } from 'vitest';
import { databaseUrl, describeDatabase } from './database-url';

const secretFields = {
  DB_HOST: 'db.internal.example.com',
  DB_PORT: '5432',
  DB_NAME: 'app',
  DB_USER: 'app_admin',
  DB_PASSWORD: 'p@ss:w/rd#1',
};

describe('databaseUrl', () => {
  it('builds a URL from the injected secret fields, encoding the password', () => {
    const url = databaseUrl(secretFields);
    expect(url).toBe(
      'postgres://app_admin:p%40ss%3Aw%2Frd%231@db.internal.example.com:5432/app?sslmode=require',
    );
    expect(decodeURIComponent(new URL(url!).password)).toBe(secretFields.DB_PASSWORD);
  });

  it('prefers an explicit DATABASE_URL', () => {
    expect(databaseUrl({ ...secretFields, DATABASE_URL: 'postgres://local/dev' })).toBe(
      'postgres://local/dev',
    );
  });

  it('returns null when any field is missing', () => {
    expect(databaseUrl({ ...secretFields, DB_PASSWORD: undefined })).toBeNull();
  });
});

describe('describeDatabase', () => {
  it('never reveals the password', () => {
    const text = describeDatabase(secretFields);
    expect(text).toBe('db.internal.example.com:5432/app');
    expect(text).not.toContain('p@ss');
  });
});
