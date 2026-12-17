// ITF permits self-hosting but not distributing font files in a repository.
// Each builder obtains the unmodified variable faces from Fontshare directly.
// https://www.fontshare.com/licenses/itf-ffl · https://api.fontshare.com/v2/css?f[]=satoshi@1,2
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const faces = [
  ['Satoshi-Variable.woff2', 'NWBQYJIM7GCZ5XWD7D26ARB3VDY55ZRT/K63EV2KZIGKLE7RANQ2U42S6SVHU5RJ7/X6XYTKIVDUW7GZTZPZNN4EUM5KH54KHF', 'e739aff9b4d02c264341d6d4872edcda28e79373aeda936f659566a1cd3eb47f'],
  ['Satoshi-VariableItalic.woff2', '3JZIFUW7KLFSPLVCIUI2DLGNIER6IFCX/MMP4RUF5LYGUAZS3DCJC3GJ6F6SAGKSN/E3NEPGEAHYCHR37DSBXHV33XCYYRE2CY', 'e7b4e0ec5fbb156df444371d62c3506fe6256db6ffb55c4982dddbb44e2de351'],
];
const directory = process.argv[2];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
await mkdir(directory, { recursive: true });
await Promise.all(faces.map(async ([file, id, expected]) => {
  const path = join(directory, file);
  try {
    if (digest(await readFile(path)) === expected) return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const response = await fetch(`https://cdn.fontshare.com/wf/${id}.woff2`, {
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`Fontshare: ${file} returned ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (digest(bytes) !== expected) throw new Error(`Unexpected Fontshare checksum: ${file}`);
  await writeFile(path, bytes);
}));
