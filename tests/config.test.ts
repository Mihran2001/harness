import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.ts';
import { makeProject, validConfig, writeConfigText } from './helpers.ts';

function configError(folder: string): string {
  try {
    loadConfig(folder);
  } catch (error) {
    if (error instanceof ConfigError) return error.message;
    throw error;
  }
  throw new Error('expected loadConfig to fail');
}

describe('loadConfig', () => {
  test('returns a valid config', () => {
    expect(loadConfig(makeProject(validConfig))).toEqual(validConfig);
  });

  test('accepts an empty protected list', () => {
    const config = { ...validConfig, protected: [] };
    expect(loadConfig(makeProject(config))).toEqual(config);
  });

  test('review may be missing, but must be true or false', () => {
    const config = { ...validConfig, review: true };
    expect(loadConfig(makeProject(config))).toEqual(config);
    expect(configError(makeProject({ ...validConfig, review: 'yes' }))).toContain(
      'review: expected boolean, got string. For example: "review": true',
    );
  });

  test('scripts may be missing, and may contain only script names', () => {
    const config = { ...validConfig, scripts: ['lint', 'test:unit'] };
    expect(loadConfig(makeProject(config))).toEqual(config);
    for (const name of ['*', 'test *', 'a && b', '', '-w']) {
      const message = configError(makeProject({ ...validConfig, scripts: ['lint', name] }));
      expect(message).toContain('scripts[1]: must be the name of an npm script.');
    }
  });

  test('hosts may be missing, and may contain only full host names', () => {
    const config = { ...validConfig, hosts: ['fastdl.mongodb.org'] };
    expect(loadConfig(makeProject(config))).toEqual(config);
    for (const host of ['*', '*.org', 'a.org:22', 'https://a.org', 'localhost', '10.0.0.1', '', '-a.org']) {
      const message = configError(makeProject({ ...validConfig, hosts: [host] }));
      expect(message).toContain('hosts[0]: must be a full host name');
    }
  });

  test('accepts the starter template', () => {
    const templates = path.join(import.meta.dirname, '..', 'templates');
    expect(loadConfig(templates)).toHaveProperty('maxBudgetUsd', 5);
  });

  test('explains how to fix a missing file', () => {
    const folder = makeProject();
    const message = configError(folder);
    expect(message).toContain(`harness.json was not found in ${folder}`);
    expect(message).toContain('templates/harness.json');
  });

  test('reports a harness.json that cannot be read', () => {
    const folder = makeProject();
    // A folder with this name exists, but cannot be read as a file.
    mkdirSync(path.join(folder, 'harness.json'));
    expect(configError(folder)).toContain('harness.json could not be read');
  });

  test('reports broken JSON', () => {
    const folder = makeProject();
    writeConfigText(folder, '{ "setup": "npm ci", }');
    expect(configError(folder)).toContain('harness.json is not valid JSON');
  });

  test('names an unknown top-level field', () => {
    const message = configError(makeProject({ ...validConfig, budget: 5 }));
    expect(message).toContain('budget: unknown field. Remove it or correct the spelling.');
  });

  test('names an unknown nested field with its full path', () => {
    const verify = { ...validConfig.verify, quik: 'echo' };
    const message = configError(makeProject({ ...validConfig, verify }));
    expect(message).toContain('verify.quik: unknown field.');
  });

  test.each(['setup', 'verify', 'protected', 'maxBudgetUsd'])('requires %s', (field) => {
    const config = Object.fromEntries(
      Object.entries(validConfig).filter(([key]) => key !== field),
    );
    const message = configError(makeProject(config));
    expect(message).toContain(`${field}: missing. Add it, for example: "${field}": `);
  });

  test.each(['quick', 'full'])('requires verify.%s', (field) => {
    const verify = Object.fromEntries(
      Object.entries(validConfig.verify).filter(([key]) => key !== field),
    );
    const message = configError(makeProject({ ...validConfig, verify }));
    expect(message).toContain(`verify.${field}: missing. Add it, for example: "${field}": `);
  });

  test('names the expected and actual type', () => {
    const message = configError(makeProject({ ...validConfig, maxBudgetUsd: '5' }));
    expect(message).toContain(
      'maxBudgetUsd: expected number, got string. For example: "maxBudgetUsd": 5',
    );
  });

  test('points at the wrong item in the protected list', () => {
    const message = configError(makeProject({ ...validConfig, protected: ['.env*', 7] }));
    expect(message).toContain('protected[1]: expected string, got number.');
  });

  test('distinguishes null from a missing field', () => {
    const message = configError(makeProject({ ...validConfig, setup: null }));
    expect(message).toContain('setup: expected string, got null.');
  });

  test.each([[[]], [null], ['text']])('rejects %j as the whole config', (config) => {
    expect(configError(makeProject(config))).toContain('harness.json must contain a JSON object');
  });

  test.each([0, -1])('rejects a budget of %d', (maxBudgetUsd) => {
    const message = configError(makeProject({ ...validConfig, maxBudgetUsd }));
    expect(message).toContain('maxBudgetUsd: must be greater than 0.');
  });

  test('rejects blank commands and patterns', () => {
    const message = configError(makeProject({ ...validConfig, setup: '  ', protected: [''] }));
    expect(message).toContain('setup: must not be blank.');
    expect(message).toContain('protected[0]: must not be blank.');
  });
});
