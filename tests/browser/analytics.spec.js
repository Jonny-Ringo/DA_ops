import { test, expect } from '@playwright/test'
import { DataItem } from 'arbundles'
import { eventTags } from '../../src/scripts/analytics-core.js'
import { readFileSync } from 'node:fs'
const publishedUrl = JSON.parse(readFileSync(new URL('../../.deployments/latest.json', import.meta.url), 'utf8')).url

test('snapshot sharing is explicit and cannot link a new page into an older deployment', async ({ page }) => {
  await setup(page)
  await page.goto('/analytics/')
  await page.locator('#source').fill('LinkedIn')
  await page.getByText('More options (optional)', { exact: true }).click()
  await expect(page.locator('#destination')).toHaveValue('current')
  await page.locator('#destination').selectOption('snapshot')
  await page.getByRole('button', { name: 'Create link', exact: true }).click()
  await expect(page.locator('#campaign-url')).toHaveValue(`${publishedUrl}?utm_source=linkedin&utm_medium=social`)
  await page.locator('#landing').selectOption('/discord-community-management-scope/')
  await expect(page.locator('.campaign-result')).toBeHidden()
  await expect(page.locator('#destination')).toHaveValue('current')
  await expect(page.locator('#destination option[value="snapshot"]')).toHaveJSProperty('disabled', true)
  await page.getByRole('button', { name: 'Create link', exact: true }).click()
  await expect(page.locator('#campaign-url')).toHaveValue('https://daops.net/discord-community-management-scope/?utm_source=linkedin&utm_medium=social')
})

async function setup(page, options = {}) {
  const events = [], errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(({ optout, testMode, dnt, deniedStorage }) => {
    if (testMode !== false) sessionStorage.setItem('da.analytics.test', 'true')
    if (optout) localStorage.setItem('da.analytics.optout', 'true')
    if (dnt) Object.defineProperty(navigator, 'doNotTrack', { value: '1' })
    if (deniedStorage) { Object.defineProperty(window, 'localStorage', { get() { throw new Error('Denied') } }); Object.defineProperty(window, 'sessionStorage', { get() { throw new Error('Denied') } }) }
  }, options)
  await page.route('**/*', async route => {
    const url = route.request().url()
    if (url.startsWith(process.env.PLAYWRIGHT_BASE_URL)) return route.continue()
    if (url === 'https://up.arweave.net/tx') {
      const item = new DataItem(route.request().postDataBuffer())
      expect(await item.isValid()).toBe(true)
      expect(item.tags.find(t => t.name === 'Environment').value).toBe('test')
      events.push(JSON.parse(item.rawData.toString()))
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    }
    return route.abort()
  })
  return { events, errors }
}

test('seasonal checkups track page visits and booking intent with campaign context', async ({ page, context }) => {
  const { events, errors } = await setup(page)
  await context.route('https://calendly.com/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>Appointment page test</h1>' }))
  await page.goto('/TaxPrep/?utm_source=discord&utm_campaign=tax_season&wallet=private')
  await expect.poll(() => events.some(e => e.type === 'page_view' && e.page === '/TaxPrep')).toBe(true)
  const popupPromise = page.waitForEvent('popup')
  await page.getByRole('link', { name: 'Book a Tax Prep Consultation', exact: true }).click()
  const popup = await popupPromise
  await expect(popup).toHaveURL('https://calendly.com/jonkwilliams/30min')
  await expect.poll(() => events.some(e => e.type === 'booking_click' && e.detail === 'service:tax-prep')).toBe(true)
  expect(events.every(e => e.source === 'discord' && e.campaign === 'tax_season')).toBe(true)
  expect(JSON.stringify(events)).not.toMatch(/private|wallet=/)
  expect(errors).toEqual([])
  await popup.close()
  await page.goto('/analytics/')
  await page.locator('#landing').selectOption('/TaxPrep/')
  await page.locator('#source').fill('Discord')
  await page.getByRole('button', { name: 'Create link', exact: true }).click()
  await expect(page.locator('#campaign-url')).toHaveValue('https://daops.net/TaxPrep/?utm_source=discord&utm_medium=social')
  await expect(page.locator('#destination option[value="snapshot"]')).toHaveJSProperty('disabled', true)
})

test('Calendly clicks retain campaign and service context without claiming a booking', async ({ page, context }) => {
  const { events, errors } = await setup(page)
  await context.route('https://calendly.com/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>Appointment page test</h1>' }))
  await page.goto('/?utm_source=linkedin&utm_medium=social&utm_campaign=launch&email=private')
  await expect.poll(() => events.filter(e => e.type === 'page_view').length).toBe(1)
  const popupPromise = page.waitForEvent('popup')
  await page.locator('.featured-project').getByRole('link', { name: 'Discuss a Reporting Project' }).click()
  const popup = await popupPromise
  await expect(popup).toHaveURL('https://calendly.com/jonkwilliams/30min')
  await expect.poll(() => events.some(e => e.type === 'booking_click')).toBe(true)
  expect(events.find(e => e.type === 'booking_click').detail).toBe('service:reporting')
  await popup.close()
  await page.goto('/about/')
  await expect.poll(() => events.some(e => e.page === '/about')).toBe(true)
  const secondPopup = page.waitForEvent('popup')
  await page.locator('.nav-cta').click()
  await (await secondPopup).close()
  await expect.poll(() => events.filter(e => e.type === 'booking_click').length).toBe(2)
  await page.goto('/')
  const supportPopup = page.waitForEvent('popup')
  await page.locator('#common-questions').getByRole('link', { name: 'Book a call with Jon' }).click()
  await (await supportPopup).close()
  await expect.poll(() => events.some(e => e.type === 'booking_click' && e.detail === 'service:customer-support')).toBe(true)
  expect(events.some(e => e.type.startsWith('form_'))).toBe(false)
  expect(new Set(events.map(e => e.session)).size).toBe(1)
  expect(events.every(e => e.campaign === 'launch')).toBe(true)
  expect(JSON.stringify(events)).not.toMatch(/private|email=/)
  expect(errors).toEqual([])
})

test('redirected campaign inquiries retain attribution and track booking and email intent', async ({ page, context }) => {
  const { events } = await setup(page)
  await context.route('https://calendly.com/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>Appointment page test</h1>' }))
  await page.goto('/community-management/?utm_source=discord&utm_campaign=community_support&email=private')
  await expect(page).toHaveURL(`${process.env.PLAYWRIGHT_BASE_URL}/?utm_source=discord&utm_campaign=community_support&email=private`)
  await expect.poll(() => events.some(e => e.type === 'page_view' && e.page === '/')).toBe(true)
  expect(events.filter(e => e.type === 'page_view')).toHaveLength(1)
  expect(events.find(e => e.type === 'page_view').source).toBe('discord')
  const popup = page.waitForEvent('popup')
  await page.locator('main [data-service="customer-support"]').first().click()
  await (await popup).close()
  await expect.poll(() => events.some(e => e.type === 'booking_click' && e.detail === 'service:customer-support')).toBe(true)
  await page.locator('main a[href^="mailto:"]').first().evaluate(link => {
    link.addEventListener('click', e => e.preventDefault())
    link.click()
  })
  await expect.poll(() => events.some(e => e.type === 'outbound_click' && e.detail === 'email')).toBe(true)
  expect(events.every(e => e.campaign === 'community_support')).toBe(true)
  expect(events.some(e => e.type.startsWith('form_'))).toBe(false)
  expect(JSON.stringify(events)).not.toMatch(/private|jonny@daops\.net|@gmail|email=/)
})

test('queued signed events retry identically after a failed upload and reload', async ({ page }) => {
  const { events } = await setup(page)
  let firstRaw
  await page.route('https://up.arweave.net/tx', route => { firstRaw ||= route.request().postDataBuffer().toString('base64'); return route.fulfill({ status: 503 }) })
  await page.goto('/')
  await expect.poll(() => !!firstRaw).toBe(true)
  const before = await page.evaluate(() => JSON.parse(sessionStorage.getItem('da.analytics.queue.v1'))[0])
  await page.unroute('https://up.arweave.net/tx')
  await page.reload()
  await expect.poll(() => events.some(e => e.id === before.event.id)).toBe(true)
  expect(before.raw).toBe(firstRaw)
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('da.analytics.queue.v1')).length)).toBe(0)
})

for (const scenario of [{ optout: true }, { dnt: true }, { testMode: false }, { deniedStorage: true }]) {
  test(`privacy/local-preview controls are respected: ${JSON.stringify(scenario)}`, async ({ page }) => {
    const { events, errors } = await setup(page, scenario)
    await page.goto('/')
    await page.waitForTimeout(300)
    expect(events).toHaveLength(0)
    expect(errors).toEqual([])
    await expect(page.locator('.page-hero .project-actions a')).toHaveAttribute('href', 'https://calendly.com/jonkwilliams/30min')
  })
}

test('dashboard renders indexed traffic safely, builds promotion links and fits mobile', async ({ page }) => {
  const { events, errors } = await setup(page)
  const session = crypto.randomUUID()
  const records = ['page_view', 'cta_click', 'booking_click'].map(type => ({ id: crypto.randomUUID(), session, time: Date.now(), type, page: '/', source: '<img src=x onerror=alert(1)>', campaign: 'launch', medium: 'social', content: '', detail: '', device: 'desktop' }))
  await page.route('**/graphql', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { transactions: { pageInfo: { hasNextPage: false }, edges: records.map(e => ({ cursor: e.id, node: { id: 'a'.repeat(43), tags: eventTags(e) } })) } } }) }))
  await page.goto('/analytics/')
  await expect(page.locator('#status')).toContainText('3 events loaded')
  await expect(page.locator('#metrics')).toContainText('100.0%')
  expect(await page.locator('#sources img').count()).toBe(0)
  await page.locator('#source').fill('linkedin')
  await page.locator('#campaign').fill('october_launch')
  await page.getByRole('button', { name: 'Create link' }).click()
  await expect(page.locator('#campaign-url')).toHaveValue(`https://daops.net/?utm_source=linkedin&utm_medium=social&utm_campaign=october_launch`)
  await page.locator('#exclude').check()
  expect(await page.evaluate(() => localStorage.getItem('da.analytics.optout'))).toBe('true')
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
    if (width !== 320) await page.screenshot({ path: `audit/analytics-${width}.png`, fullPage: true })
  }
  expect(events).toHaveLength(0)
  expect(errors).toEqual([])
})

test('dashboard distinguishes service failure from zero traffic', async ({ page }) => {
  await setup(page)
  await page.route('**/graphql', route => route.fulfill({ status: 503 }))
  await page.goto('/analytics/')
  await expect(page.locator('#status')).toContainText('No traffic totals are available yet.')
  await expect(page.locator('#metrics strong').first()).toHaveText('-')
  await expect(page.locator('#export')).toBeDisabled()
})

test('dashboard keeps historical community-page traffic alongside new homepage visits', async ({ page }) => {
  await setup(page)
  const records = ['/community-management', '/'].map((path, i) => ({
    id: crypto.randomUUID(), session: crypto.randomUUID(), time: Date.now() - (1 - i) * 86400000,
    type: 'page_view', page: path, source: 'email', medium: 'cold_email', campaign: 'community_support', content: '', detail: '', device: 'desktop',
  }))
  await page.route('**/graphql', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ data: { transactions: { pageInfo: { hasNextPage: false }, edges: records.map(e => ({ cursor: e.id, node: { id: 'a'.repeat(43), tags: eventTags(e) } })) } } }),
  }))
  await page.goto('/analytics/')
  await expect(page.locator('#status')).toContainText('2 events loaded')
  await expect(page.locator('#pages')).toContainText('/community-management')
  await expect(page.locator('#pages .analytics-row')).toHaveCount(2)
  await expect(page.locator('#pages .analytics-row').filter({ hasText: '/community-management' }).locator('strong')).toHaveText('1')
  for (const record of records) {
    const date = new Date(record.time).toISOString().slice(0, 10)
    await expect(page.locator(`#timeline [data-date="${date}"]`)).toHaveAttribute('aria-label', `${date}: 1 page views`)
  }
  await expect(page.locator('#landing option[value="/community-management/"]')).toHaveCount(0)
})

test('share links accept the screenshot phrases and preserve every supplied label', async ({ page }) => {
  await setup(page)
  await page.goto('/analytics/')
  await expect(page.locator('.campaign-options')).not.toHaveAttribute('open')
  await page.locator('#landing').selectOption('/about/')
  await page.locator('#source').fill('X')
  await page.locator('#campaign').fill('October Spooky Vibes')
  await page.getByText('More options (optional)', { exact: true }).click()
  await page.locator('#medium').selectOption('social')
  await page.locator('#content').fill('Does your community need support')
  await page.getByRole('button', { name: 'Create link', exact: true }).click()
  await expect(page.locator('#campaign-url')).toHaveValue(`https://daops.net/about/?utm_source=x&utm_medium=social&utm_campaign=october_spooky_vibes&utm_content=does_your_community_need_support`)
  await expect(page.locator('#campaign-summary')).toContainText('october_spooky_vibes')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('button', { name: 'Copy link', exact: true }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await page.locator('#campaign-url').inputValue())
  await page.locator('#campaign').fill('New group')
  await expect(page.locator('.campaign-result')).toBeHidden()
  await page.getByRole('button', { name: 'Create link', exact: true }).click()
  await expect(page.locator('#campaign-url')).toHaveValue(/utm_campaign=new_group/)
  for (const width of [1200, 390]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
    await page.locator('#share-link-panel').screenshot({ path: `audit/share-link-${width}.png` })
  }
})

test('share links work with only a source and reject unusable labels without stale links', async ({ page }) => {
  await setup(page)
  await page.goto('/analytics/')
  await page.locator('#source').fill('Email')
  await page.getByRole('button', { name: 'Create link', exact: true }).click()
  await expect(page.locator('#campaign-url')).toHaveValue(`https://daops.net/?utm_source=email&utm_medium=email`)
  await page.locator('#campaign').fill('!!!')
  await page.getByRole('button', { name: 'Create link', exact: true }).click()
  await expect(page.locator('.campaign-result')).toBeHidden()
  expect(await page.locator('#campaign').evaluate(el => el.validationMessage)).toContain('Include at least one letter')
  await page.locator('#campaign').fill('October launch')
  await page.getByRole('button', { name: 'Create link', exact: true }).click()
  await expect(page.locator('#campaign-url')).toHaveValue(/utm_campaign=october_launch/)
})

test('all content pages track, scroll and engagement record, privacy page does not track', async ({ page }) => {
  const { events, errors } = await setup(page)
  for (const path of ['/', '/about/', '/TaxPrep/', '/discord-community-management-scope/', '/technical-support-escalation/']) {
    await page.goto(path)
    await expect.poll(() => events.some(e => e.type === 'page_view' && e.page === (path.replace(/\/$/, '') || '/'))).toBe(true)
  }
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
  await expect.poll(() => events.some(e => e.type === 'scroll_depth' && e.detail === '100')).toBe(true)
  await expect.poll(() => events.some(e => e.type === 'engaged_visit'), { timeout: 20000 }).toBe(true)
  await page.goto('/privacy/')
  expect(events.some(e => e.page === '/privacy')).toBe(false)
  await page.locator('[data-analytics-preference]').click()
  await expect(page.locator('[data-analytics-preference]')).toHaveText('Analytics off in this browser')
  expect(await page.evaluate(() => sessionStorage.getItem('da.analytics.queue.v1'))).toBe(null)
  expect(errors).toEqual([])
})
