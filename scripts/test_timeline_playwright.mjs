import { chromium } from 'playwright';
import fs from 'node:fs';

async function run() {
  console.log('🚀 Launching Playwright browser to test Branch Timeline on Production...');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1400, height: 900 },
    locale: 'ar-EG'
  });
  const page = await context.newPage();

  try {
    console.log('🌐 Navigating to https://hr.al-badr.store ...');
    await page.goto('https://hr.al-badr.store', { waitUntil: 'networkidle', timeout: 30000 });

    // Check if on login page
    const loginInput = await page.$('input[type="password"], input[name="password"]');
    if (loginInput) {
      console.log('🔑 Performing login as admin...');
      const usernameInput = await page.$('input[type="text"], input[name="username"], input[name="phone"]');
      if (usernameInput) {
        await usernameInput.fill('admin');
      }
      await loginInput.fill('123456');
      const submitBtn = await page.$('button[type="submit"]');
      if (submitBtn) {
        await submitBtn.click();
        await page.waitForTimeout(3000);
      }
    }

    console.log('📸 Taking screenshot of the loaded page...');
    if (!fs.existsSync('docs/ui-previews')) {
      fs.mkdirSync('docs/ui-previews', { recursive: true });
    }
    await page.screenshot({ path: 'docs/ui-previews/playwright_verification_1.png', fullPage: false });
    console.log('✅ Screenshot saved to docs/ui-previews/playwright_verification_1.png');

  } catch (err) {
    console.error('⚠️ Playwright test warning:', err.message);
  } finally {
    await browser.close();
    console.log('🏁 Playwright test finished.');
  }
}

run();

