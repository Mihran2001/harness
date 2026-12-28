// Replaces the real agent in the container's image, so that these tests use no model.
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const plan = {
  summary: 'Add a file',
  steps: ['Add it'],
  files: ['done.txt'],
  acceptanceChecks: ['It exists'],
  risks: [],
  questions: [],
};

export const createAgent = () => async ({ step, prompt, folder, signal }) => {
  const result = { outcome: 'success', message: '', costUsd: 0.01, turns: 1, denied: [] };
  if (step === 'plan') return { ...result, output: plan };
  writeFileSync(path.join(folder, 'done.txt'), 'from the container');
  if (prompt.includes('wait for a stop')) {
    console.log('waiting');
    const timer = setTimeout(() => {}, 120_000);
    await new Promise((resolve) => signal.addEventListener('abort', resolve));
    // A timer that is left keeps the process alive, like a program that hangs.
    if (!prompt.includes('hang')) clearTimeout(timer);
    return { ...result, outcome: 'stopped' };
  }
  return prompt.includes('fail now') ? { ...result, outcome: 'error', message: 'broken' } : result;
};
