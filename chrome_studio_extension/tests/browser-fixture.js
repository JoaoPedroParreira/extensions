import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const bundledPlaywright = resolve(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
export const artifacts = fileURLToPath(new URL('./artifacts/', import.meta.url));

export async function launchFixtureBrowser(options = {}) {
  let playwright;
  const override = process.env.VS_PLAYWRIGHT_PATH;
  try {
    playwright = require(override || 'playwright');
  } catch (error) {
    if (override || error.code !== 'MODULE_NOT_FOUND' || !existsSync(bundledPlaywright)) {
      throw new Error('Playwright indisponível. Instala o módulo playwright ou define VS_PLAYWRIGHT_PATH.', { cause: error });
    }
    playwright = require(bundledPlaywright);
  }
  await mkdir(artifacts, { recursive: true });
  const executablePath = process.env.VS_CHROME_PATH;
  try {
    return await playwright.chromium.launch({
      ...(executablePath ? { executablePath } : { channel: 'chrome' }),
      headless: true,
      ...options
    });
  } catch (error) {
    throw new Error(`Falha ao iniciar o Chrome de teste. Confirma a instalação ou define VS_CHROME_PATH. ${error.message}`, { cause: error });
  }
}
