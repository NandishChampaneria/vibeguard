import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const copies = [
  ['src/overlay/index.html', 'build/overlay/index.html'],
  ['src/overlay/overlay.css', 'build/overlay/overlay.css'],
  ['src/onboarding/index.html', 'build/onboarding/index.html'],
  ['assets', 'build/assets']
];

for (const [source, destination] of copies) {
  mkdirSync(dirname(destination), { recursive: true });
  if (existsSync(source)) {
    cpSync(source, destination, { recursive: true });
  }
}
