import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

for (const directory of ['rights', 'lineage', 'distribution', 'audit', 'journal', 'bin', 'examples', 'test']) {
  for (const name of readdirSync(directory)) {
    if (!name.endsWith('.mjs')) continue;
    const result = spawnSync(process.execPath, ['--check', directory + '/' + name], { stdio: 'inherit' });
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
