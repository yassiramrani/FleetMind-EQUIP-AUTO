#!/usr/bin/env node
/**
 * End-to-end smoke tests for FleetMind-Demo.html.
 *
 * Uses only Node.js 24+ built-ins and a local Chrome/Edge install (no npm install).
 *   node tests/demo.test.mjs
 *   node tests/demo.test.mjs --screenshots
 *
 * If the environment blocks browser child processes (some sandboxes do), launch
 * Chrome/Edge yourself with --remote-debugging-port=9222 and run:
 *   FLEETMIND_CDP_PORT=9222 node tests/demo.test.mjs
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEMO = join(ROOT, 'FleetMind-Demo.html');
const TAKE_SCREENSHOTS = process.argv.includes('--screenshots');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
].filter(Boolean);

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const failures = [];
let checks = 0;

function check(condition, message, detail = '') {
  checks += 1;
  if (!condition) {
    failures.push(`${message}${detail ? ` — ${detail}` : ''}`);
    console.error(`  FAIL  ${message}${detail ? ` — ${detail}` : ''}`);
  }
}

function equal(actual, expected, message) {
  check(actual === expected, message, `attendu ${JSON.stringify(expected)}, obtenu ${JSON.stringify(actual)}`);
}

class CdpClient {
  constructor(webSocketUrl) {
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    this.ws = new WebSocket(webSocketUrl);
  }

  async open() {
    await new Promise((resolvePromise, reject) => {
      this.ws.addEventListener('open', resolvePromise, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('Connexion WebSocket CDP impossible')), { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(`${message.error.code}: ${message.error.message}`));
        else pending.resolve(message.result);
      } else if (message.method) {
        for (const handler of this.handlers.get(message.method) || []) handler(message.params);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolvePromise, reject) => {
      this.pending.set(id, { resolve: resolvePromise, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, handler) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(handler);
  }

  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

async function waitForFile(path, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (existsSync(path)) return;
    await sleep(80);
  }
  throw new Error(`Délai dépassé en attendant ${path}`);
}

function killBrowserTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 });
  } else {
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
  }
}

async function launchBrowser() {
  let lastError = null;
  for (const chrome of CHROME_CANDIDATES.filter((candidate) => existsSync(candidate))) {
    const profile = mkdtempSync(join(tmpdir(), 'fleetmind-demo-test-'));
    const child = spawn(chrome, [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--window-size=1440,1000',
      'about:blank'
    ], { stdio: 'ignore' });
    const portFile = join(profile, 'DevToolsActivePort');
    try {
      await waitForFile(portFile, 7000);
      const [port] = readFileSync(portFile, 'utf8').split(/\r?\n/);
      const target = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }).then((response) => response.json());
      return { child, profile, target, close: async () => {
        killBrowserTree(child);
        await sleep(350);
        try { rmSync(profile, { recursive: true, force: true }); } catch { /* A browser helper can still hold a lock briefly. */ }
      } };
    } catch (error) {
      lastError = new Error(`${chrome} n’a pas démarré : ${error.message}`);
      killBrowserTree(child);
      await sleep(250);
      try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
  throw lastError || new Error('Chrome ou Edge introuvable. Définissez CHROME_PATH.');
}

async function main() {
  if (!existsSync(DEMO)) throw new Error(`Démo introuvable : ${DEMO}`);
  const attachedPort = process.env.FLEETMIND_CDP_PORT;
  let browser;
  if (attachedPort) {
    const target = await fetch(`http://127.0.0.1:${attachedPort}/json/new?about:blank`, { method: 'PUT' }).then((response) => response.json());
    browser = { target, close: async () => {
      try { await fetch(`http://127.0.0.1:${attachedPort}/json/close/${target.id}`); } catch { /* Le navigateur appartient à l’appelant. */ }
    } };
  } else {
    browser = await launchBrowser();
  }
  const cdp = new CdpClient(browser.target.webSocketDebuggerUrl);
  const pageErrors = [];
  const consoleErrors = [];
  try {
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    cdp.on('Runtime.exceptionThrown', (event) => pageErrors.push(event.exceptionDetails?.text || 'exception inconnue'));
    cdp.on('Runtime.consoleAPICalled', (event) => {
      if (event.type === 'error') consoleErrors.push(event.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
    });
    cdp.on('Log.entryAdded', (event) => {
      if (event.entry.level === 'error') consoleErrors.push(event.entry.text);
    });

    const evaluate = async (expression) => {
      const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      }
      return result.result.value;
    };
    const click = (id) => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
    const text = async (id) => String(await evaluate(`document.getElementById(${JSON.stringify(id)}).textContent.trim()`))
      .replace(/[\u00a0\u202f]/g, ' ').trim();
    const attr = (id, name) => evaluate(`document.getElementById(${JSON.stringify(id)}).getAttribute(${JSON.stringify(name)})`);
    const state = () => evaluate(`document.getElementById('app').dataset.state`);
    const setRange = (id, value) => evaluate(`(() => {
      const el = document.getElementById(${JSON.stringify(id)});
      el.value = ${JSON.stringify(String(value))};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return el.value;
    })()`);
    const reset = async () => {
      await click('reset');
      await sleep(30);
    };

    const loaded = new Promise((resolvePromise) => cdp.on('Page.loadEventFired', resolvePromise));
    await cdp.send('Page.navigate', { url: pathToFileURL(DEMO).href });
    await loaded;
    await sleep(300);

    console.log('\nScénario de référence');
    equal(await text('choice'), 'Priorité au fourgon B', 'Le fourgon B est prioritaire par défaut');
    equal(await text('ga'), '280 DH', 'Gain net de A');
    equal(await text('gb'), '700 DH', 'Gain net de B');
    check((await text('why')).includes('420 DH'), 'L’écart affiché est de 420 DH');
    equal(await text('break-even'), '3 200 DH', 'Le seuil d’égalité est de 3 200 DH');
    equal(await attr('b', 'data-winner'), 'true', 'La carte B est marquée prioritaire');
    equal(await attr('a', 'data-winner'), 'false', 'La carte A n’est pas marquée prioritaire');
    check((await evaluate(`document.querySelectorAll('#sensitivity-chart line').length`)) >= 10, 'Le graphique de sensibilité est dessiné');
    check((await evaluate(`document.querySelectorAll('#sensitivity-chart circle').length`)) >= 1, 'Le point de situation actuelle est dessiné');
    equal(await attr('swap', 'aria-pressed'), 'false', 'La relève est inactive au départ');

    console.log('Scénarios éclair');
    await click('swap');
    equal(await text('choice'), 'Priorité au fourgon A', 'Avec relève, le fourgon A passe devant');
    equal(await text('gb'), '100 DH', 'Gain net de B avec relève');
    check((await text('why')).includes('180 DH'), 'L’écart avec relève est de 180 DH');
    equal(await attr('swap', 'aria-pressed'), 'true', 'Le bouton de relève est actif');
    equal(await text('swap-label'), 'Retirer la relève de B', 'Le libellé du bouton de relève bascule');
    check((await text('b-context')).includes('Avec relève'), 'Le contexte de B signale la relève');
    await click('tie');
    equal(await state(), 'tie', 'Le bouton d’égalité produit une égalité');
    equal(await text('choice'), 'Les deux contrôles se valent', 'Titre de l’état d’égalité');
    equal(await text('gb'), '280 DH', 'Gain net de B au seuil d’égalité');
    equal(await attr('a', 'data-tie'), 'true', 'La carte A est marquée à égalité');
    equal(await attr('b', 'data-tie'), 'true', 'La carte B est marquée à égalité');
    equal(await attr('tie', 'aria-pressed'), 'true', 'Le scénario d’égalité est actif');
    await reset();
    equal(await text('choice'), 'Priorité au fourgon B', 'Réinitialisation : B redevient prioritaire');
    equal(await text('gb'), '700 DH', 'Réinitialisation : gain de B restauré');
    equal(await attr('swap', 'aria-pressed'), 'false', 'Réinitialisation : relève inactive');

    console.log('Hypothèses et cas limites');
    await setRange('eff', 0);
    equal(await state(), 'none', 'Une part évitable nulle ne justifie aucun contrôle');
    equal(await text('choice'), 'Aucun gain positif', 'Titre sans gain positif');
    equal(await text('gb'), '−200 DH', 'Gain négatif formaté avec une vraie minuscule');
    equal(await text('break-even'), '—', 'Le seuil n’est pas affiché si la part évitable est nulle');
    check((await text('threshold-note')).includes('part évitable nulle'), 'La note explique le cas part évitable nulle');
    await reset();
    await setRange('fee', 1000);
    equal(await state(), 'none', 'Un coût d’intervention trop élevé annule le gain');
    check((await text('threshold-note')).includes('aucun des deux contrôles ne couvre son coût'), 'La note signale qu’aucun contrôle n’est rentable');
    await reset();
    await setRange('pb', 0);
    equal(await state(), 'recommend', 'Avec un risque B nul et A positif, le classement reste en faveur de A');
    equal(await text('verdict-metric-label'), 'Écart en faveur de A', 'Le gagnant est mis à jour dans la métrique');
    equal(await text('break-even'), '—', 'Pas de seuil avec un risque B nul');
    check((await text('threshold-note')).includes('risque de panne de B est nul'), 'La note explique le risque B nul');
    await reset();
    await setRange('eff', 100);
    await setRange('fee', 0);
    await setRange('pa', 0);
    await setRange('ca', 0);
    await setRange('pb', 0);
    await setRange('cb', 0);
    equal(await state(), 'none', 'Deux gains nuls ne déclenchent pas de priorité');
    await reset();

    console.log('Garde-fous');
    await click('safety');
    equal(await state(), 'safety', 'L’alerte de sécurité suspend le classement');
    equal(await text('choice'), 'Classement suspendu', 'Titre en alerte critique');
    equal(await attr('safety', 'aria-pressed'), 'true', 'Le bouton d’alerte est pressé');
    equal(await text('gb'), '—', 'Le gain est masqué pendant l’alerte');
    equal(await attr('b', 'data-winner'), 'false', 'Aucune carte n’est prioritaire pendant l’alerte');
    check((await evaluate(`document.getElementById('b').classList.contains('is-suspended')`)), 'La carte B est visuellement suspendue');
    check((await text('threshold-note')).startsWith('Classement suspendu'), 'La note de sensibilité signale la suspension');
    equal(await evaluate(`document.getElementById('decision').selectedOptions[0].textContent`), 'Transmettre au responsable de sécurité', 'Le journal propose l’escalade en alerte critique');
    await click('review');
    equal(await state(), 'safety', 'L’alerte sécurité reste prioritaire sur la revue manuelle');
    await click('safety');
    equal(await state(), 'review', 'La revue manuelle apparaît une fois l’alerte levée');
    equal(await text('choice'), 'Revue manuelle requise', 'Titre en revue manuelle');
    check((await evaluate(`document.getElementById('decision').selectedOptions[0].textContent`)).includes('revue manuelle'), 'Le journal propose la revue manuelle');
    await reset();
    equal(await state(), 'recommend', 'La réinitialisation lève les garde-fous');
    equal(await attr('review', 'aria-pressed'), 'false', 'La revue manuelle est désactivée après réinitialisation');

    console.log('Journal de décision');
    equal(await text('log-count'), '0', 'Le journal est vide dans un profil neuf');
    equal(await evaluate(`document.getElementById('decision').value`), 'control:B', 'La décision recommandée est présélectionnée');
    await click('commit');
    equal(await text('log-count'), '1', 'Une décision est ajoutée au journal');
    check((await text('log-list')).includes('Programmer le contrôle du fourgon B'), 'Le journal reprend la décision');
    check((await evaluate(`JSON.parse(localStorage.getItem('fleetmind.journal.v1')).length`)) === 1, 'Le journal est persisté dans localStorage');
    await click('swap');
    equal(await evaluate(`document.getElementById('decision').value`), 'control:A', 'Le journal suit le changement de priorité');
    await evaluate(`(() => { const select = document.getElementById('decision'); select.value = 'control:B'; })()`);
    await click('commit');
    equal(await text('log-count'), '2', 'Une décision de l’atelier différente de la recommandation peut être consignée');
    check((await text('log-list')).includes('Contrôler le fourgon B — choix de l’atelier'), 'Le journal conserve le choix explicite de l’atelier');
    await cdp.send('Page.reload');
    await sleep(450);
    equal(await text('log-count'), '2', 'Le journal survit à un rechargement de page');
    await evaluate(`window.confirm = () => true`);
    await click('clear-log');
    equal(await text('log-count'), '0', 'Le journal peut être effacé');
    check((await evaluate(`JSON.parse(localStorage.getItem('fleetmind.journal.v1')).length`)) === 0, 'L’effacement est persisté');
    await reset();

    console.log('Accessibilité et mise en page');
    const rangeLabels = await evaluate(`[...document.querySelectorAll('input[type=range]')].every((input) => document.querySelector('label[for="' + input.id + '"]'))`);
    check(rangeLabels, 'Chaque curseur possède un libellé associé');
    const emptyButtons = await evaluate(`[...document.querySelectorAll('button')].every((button) => button.type === 'button')`);
    check(emptyButtons, 'Tous les boutons sont explicitement de type button');
    check((await evaluate(`document.getElementById('sensitivity-chart').getAttribute('aria-label').length`)) > 30, 'Le graphique possède une description accessible');
    check((await evaluate(`document.querySelectorAll('svg title, svg desc').length`)) === 0, 'Pas de titre SVG en double avec aria-label');
    const desktop = await evaluate(`({ w: innerWidth, sw: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight })`);
    check(desktop.sw <= desktop.w + 1, 'Aucun débordement horizontal en 1440 px', JSON.stringify(desktop));

    if (TAKE_SCREENSHOTS) {
      const dir = join(ROOT, 'tests', 'screenshots');
      mkdirSync(dir, { recursive: true });
      const freshLoad = new Promise((resolvePromise) => cdp.on('Page.loadEventFired', resolvePromise));
      await cdp.send('Page.reload');
      await freshLoad;
      await sleep(350);
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
      await sleep(150);
      const metrics = await cdp.send('Page.getLayoutMetrics');
      const content = metrics.cssContentSize || metrics.contentSize;
      const shot = await cdp.send('Page.captureScreenshot', {
        format: 'png', captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: Math.ceil(content.width), height: Math.ceil(content.height), scale: 1 }
      });
      writeFileSync(join(dir, 'desktop-1440.png'), Buffer.from(shot.data, 'base64'));
      console.log(`  Capture : tests/screenshots/desktop-1440.png (${Math.round(content.height)} px de haut)`);
    }

    for (const viewport of [{ width: 1024, height: 900 }, { width: 768, height: 900 }, { width: 390, height: 844 }]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: viewport.width < 500 });
      await evaluate(`window.dispatchEvent(new Event('resize'))`);
      await sleep(260);
      const layout = await evaluate(`({
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        chartWidth: Math.round(document.getElementById('sensitivity-chart').getBoundingClientRect().width),
        columns: getComputedStyle(document.querySelector('.vans')).gridTemplateColumns.split(' ').length,
        consoleColumns: getComputedStyle(document.querySelector('.console')).gridTemplateColumns.split(' ').length,
        chartViewBox: document.getElementById('sensitivity-chart').getAttribute('viewBox')
      })`);
      check(layout.scrollWidth <= layout.innerWidth + 1, `Aucun débordement horizontal en ${viewport.width} px`, JSON.stringify(layout));
      check(layout.chartWidth > 250, `Le graphique reste lisible en ${viewport.width} px`);
      equal(layout.columns, viewport.width <= 680 ? 1 : 2, `Colonnes des fourgons en ${viewport.width} px`);
      equal(layout.consoleColumns, viewport.width <= 1120 ? 1 : 2, `Colonnes du poste de décision en ${viewport.width} px`);
      check(layout.chartViewBox.startsWith(`0 0 ${Math.round(layout.chartWidth)}`), `Le graphique se redimensionne en ${viewport.width} px`, layout.chartViewBox);

      if (TAKE_SCREENSHOTS && (viewport.width === 390 || viewport.width === 768)) {
        const metrics = await cdp.send('Page.getLayoutMetrics');
        const content = metrics.cssContentSize || metrics.contentSize;
        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'png', captureBeyondViewport: true,
          clip: { x: 0, y: 0, width: Math.ceil(content.width), height: Math.ceil(content.height), scale: 1 }
        });
        writeFileSync(join(ROOT, 'tests', 'screenshots', `responsive-${viewport.width}.png`), Buffer.from(shot.data, 'base64'));
        console.log(`  Capture : tests/screenshots/responsive-${viewport.width}.png`);
      }
    }

    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await sleep(150);
    check(pageErrors.length === 0, 'Aucune exception JavaScript pendant le parcours', pageErrors.join(' | '));
    check(consoleErrors.length === 0, 'Aucune erreur console pendant le parcours', consoleErrors.join(' | '));
  } finally {
    cdp.close();
    await browser.close();
  }

  console.log(`\n${checks - failures.length}/${checks} vérifications réussies.`);
  if (failures.length) {
    console.error(`\n${failures.length} échec(s) :`);
    failures.forEach((failure) => console.error(` - ${failure}`));
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
