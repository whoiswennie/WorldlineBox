import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { commandIds, declaration, declarationPath, version } from './automation-declarations.mjs';

mkdirSync(path.dirname(declarationPath), { recursive: true });
if (!existsSync(declarationPath) || readFileSync(declarationPath, 'utf8') !== declaration) {
  writeFileSync(declarationPath, declaration, 'utf8');
}
console.log(`[automation] API v${version}, ${commandIds.length} commands: docs/manual/scripts/automation-api.d.ts`);
