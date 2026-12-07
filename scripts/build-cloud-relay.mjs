// Prepara gli asset statici della web app standalone per il deploy del relay.
// La stessa Worker espone /proxy+/media e serve l'app su HTTPS: chi non ha un
// PC apre l'URL workers.dev e installa la PWA da Safari.
import { cpSync, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const src = join(root, 'out', 'renderer');
const dst = join(root, 'cloud', 'relay', 'public');

if (!existsSync(join(src, 'index.html'))) {
  console.error('[cloud-relay] out/renderer/index.html mancante — esegui prima npm run build');
  process.exit(1);
}

rmSync(dst, { recursive: true, force: true });
cpSync(src, dst, { recursive: true });

// Pagine statiche fuori dalla SPA: /download (hub con i bottoni per piattaforma)
// e /guida (installazione illustrata). Vivono nel repo sotto cloud/relay/pages
// e non dipendono dal build del renderer — niente invocazioni Worker, costo 0.
const pages = join(root, 'cloud', 'relay', 'pages');
if (existsSync(pages)) cpSync(pages, dst, { recursive: true });

function count(dir) {
  let n = 0;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    n += statSync(p).isDirectory() ? count(p) : 1;
  }
  return n;
}
console.log(`[cloud-relay] ${count(dst)} asset copiati in cloud/relay/public`);
