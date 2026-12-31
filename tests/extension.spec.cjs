const { test, expect, chromium } = require('@playwright/test')
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const { once } = require('node:events')

test('extension: connect, parse, direct, fallback, background completion', async ({}, t) => {
  test.setTimeout(90000)
  const dir = t.outputPath('extension')
  fs.cpSync(path.resolve('frontend'), dir, { recursive: true })
  const file = path.join(dir, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(file))
  manifest.host_permissions = ['http://127.0.0.1/*']
  manifest.optional_host_permissions = ['https://*/*']
  fs.writeFileSync(file, JSON.stringify(manifest))
  const out = t.outputPath('downloads')
  fs.mkdirSync(out, { recursive: true })
  const server = http.createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = 'http://127.0.0.1:' + server.address().port
  const token = 'x'.repeat(40)
  let calls = 0
  let lastJob
  server.on('request', (req, res) => {
    const json = body => {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(body))
    }
    if (req.url === '/file/signed') {
      res.setHeader('Content-Type', 'video/mp4')
      return res.end('merged')
    }
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.statusCode = 401
      return json({detail:'unauthorized'})
    }
    if (req.url === '/api/check') return json({ok:true, ffmpeg:true})
    if (req.url === '/api/parse') return json({title:'山间溪流', site:'Demo', duration:57, formats:[
      { key:'720', ext:'mp4', direct:'https://cdn.example.org/demo.mp4', fps:30, size:1000000 },
      { key:'audio', ext:'m4a' }
    ]})
    if (req.url === '/api/jobs') {
      calls++
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => { lastJob = JSON.parse(body); json({id:'one'}) })
      return
    }
    if (req.url.endsWith('/ticket')) return json({path:'/file/signed'})
    return json({stage:'ready',filename:'media.mp4'})
  })
  const context = await chromium.launchPersistentContext(t.outputPath('profile'), {
    channel: process.env.TEST_EDGE ? 'msedge' : 'chromium', headless: true,
    args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
    downloadsPath: out
  })
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', {timeout:10000})
    const base = new URL(worker.url()).origin === 'null' ? 'chrome-extension://' + new URL(worker.url()).host : new URL(worker.url()).origin
    const page = await context.newPage()

    await page.goto(base + '/options.html')
    await page.locator('#file').setInputFiles({name:'settings.json',mimeType:'application/json',
      buffer:Buffer.from(JSON.stringify({endpoint,token}))})
    // Exercise options handling without clicking browser permission dialogs in CI.

    await page.locator('#connect').click()
    await expect(page.locator('#notice')).toContainText('连接成功')
    await page.goto(base + '/popup.html')
    await page.fill('#url', 'https://example.org/movie')
    await page.click('#parse')
    await expect(page.locator('#title')).toHaveText('山间溪流')
    await expect(page.locator('#rows label')).toHaveCount(2)
    // Stub only the browser's download boundary. No external sites are contacted.
    await worker.evaluate(() => {
      let count = 0
      chrome.downloads.download = async ({url}) => {
        if (++count === 1 && url === 'https://cdn.example.org/demo.mp4') return 501
        if (count === 2 && url === 'https://cdn.example.org/demo.mp4') return 502
        if (url.endsWith('/file/signed') && await (await fetch(url)).text() === 'merged') return 503
        throw Error('unexpected request')
      }
      chrome.downloads.search = async ({id}) => [id === 502
        ? {state:'interrupted',error:'SERVER_FORBIDDEN'} : {state:'complete'}]
    })
    await page.click('#get')
    await expect(page.locator('#status')).toContainText('已保存')
    expect(calls).toBe(0)
    await page.click('#get')
    await expect(page.locator('#route')).toHaveText('后端处理')
    await page.close()
    const next = await context.newPage()
    await next.goto(base + '/popup.html')
    await expect(next.locator('#status')).toContainText('已保存', { timeout: 12000 })
    expect(calls).toBe(1)
    expect(lastJob).toEqual({url:'https://example.org/movie', key:'720'})
    await expect(next.locator('#compression')).toHaveCount(0)
  } finally {
    server.close()
    await context.close()
  }
})
