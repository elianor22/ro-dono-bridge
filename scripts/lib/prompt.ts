import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

/** Terminal questions, with an option to keep the answer off the screen. */
export function createPrompt() {
  let hideInput = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!hideInput) {
        process.stdout.write(chunk);
      }
      done();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });

  return {
    ask: (question: string): Promise<string> => rl.question(question),
    async askHidden(question: string): Promise<string> {
      process.stdout.write(question);
      hideInput = true;
      try {
        return await rl.question('');
      } finally {
        hideInput = false;
        process.stdout.write('\n');
      }
    },
    close: () => rl.close(),
  };
}

export type Prompt = ReturnType<typeof createPrompt>;
