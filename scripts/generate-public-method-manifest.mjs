import fs from 'fs';
import path from 'path';

const root = process.cwd();
const inputPath = path.resolve(root, 'node_modules/@actual-app/api/@types/methods.d.ts');
const outputPath = path.resolve(root, 'src/tools/public-method-manifest.json');

const contents = fs.readFileSync(inputPath, 'utf8');
const methods = [...contents.matchAll(/^export declare function\s+([A-Za-z0-9_]+)/gm)].map((m) => m[1]);

const payload = {
  generated_at: new Date().toISOString(),
  source: '@actual-app/api/@types/methods.d.ts',
  method_count: methods.length,
  methods,
};

fs.writeFileSync(outputPath, JSON.stringify(payload, null, 2) + '\n');
console.log(`Wrote ${methods.length} methods to ${outputPath}`);
