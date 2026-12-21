import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, type Io } from '../src/cli.js';
import { startMockServer, type MockOptions, type MockServer } from '../src/mock/server.js';

export interface Harness {
  mock: MockServer;
  configDir: string;
  /** Run the CLI like a user would. `tty` controls whether confirmation prompts can be answered. */
  cli: (args: string[], extra?: { tty?: boolean; answer?: boolean; env?: Record<string, string>; stdin?: string }) => Promise<{ code: number; out: string; err: string }>;
  close: () => Promise<void>;
}

export async function harness(opts: MockOptions = {}): Promise<Harness> {
  const mock = await startMockServer(opts);
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zliptal-cli-test-'));
  const cli: Harness['cli'] = async (args, extra = {}) => {
    let out = '';
    let err = '';
    const io: Io = {
      out: (s) => void (out += s.endsWith('\n') ? s : s + '\n'),
      err: (s) => void (err += s.endsWith('\n') ? s : s + '\n'),
      confirm: async () => (extra.tty ? (extra.answer ?? true) : null),
      readStdin: async () => extra.stdin ?? '',
      env: { ZLIPTAL_CONFIG_DIR: configDir, ZLIPTAL_API_URL: mock.url, ...(extra.env ?? {}) },
      sleep: async () => undefined,
    };
    const code = await run(args, io);
    return { code, out, err };
  };
  return {
    mock,
    configDir,
    cli,
    close: async () => {
      await mock.close();
      fs.rmSync(configDir, { recursive: true, force: true });
    },
  };
}
