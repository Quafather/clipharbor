const { test, expect, chromium } = require('@playwright/test')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { once } = require('node:events')

test('real extension transfers, queue, range fallback, controls and player gestures', async ({}, t) => {
  test.setTimeout(120000)
  const ext = t.outputPath('extension'), profile = t.outputPath('profile'), dir = t.outputPath('files')
  fs.cpSync(path.resolve('frontend'),ext,{recursive:true})
  fs.mkdirSync(path.join(profile,'Default'),{recursive:true})
  fs.mkdirSync(dir,{recursive:true})
  fs.writeFileSync(path.join(profile,'Default','Preferences'),JSON.stringify({download:{default_directory:dir,prompt_for_download:false}}))
  const manifest = JSON.parse(fs.readFileSync(path.join(ext,'manifest.json')))
  manifest.host_permissions = ['http://127.0.0.1/*']
  manifest.content_scripts[0].matches.push('http://127.0.0.1/*')
  fs.writeFileSync(path.join(ext,'manifest.json'),JSON.stringify(manifest))

  const block = 2**21
  const body = Buffer.alloc(6*block+151)
  for (let i=0; i<body.length; i++) body[i]= i % 251
  const clips = [0,1,2,3,4].map(n => Buffer.concat([Buffer.from([71]),Buffer.alloc(187,n)]))
  let parsing = 0, jobs = 0, busy = 0, peak = 0, rangeRetry = 0, tsRetry = 0
  const requests = []
  const server = http.createServer((req,res) => {
    const url = req.url
    if (url === '/player') {
      res.setHeader('Content-Type','text/html')
      return res.end('<video width="520" height="300" style="background:black"></video>')
    }
    if (url === '/api/parse') {
      parsing++
      res.setHeader('Content-Type','application/json')
      return res.end(JSON.stringify({title:'暮色中的山谷',site:'Demo',duration:26,formats:[{key:'1080',ext:'mp4',primary:{id:'0',url:endpoint+'/no-range',kind:'file',ext:'mp4',size:body.length}}]}))
    }
    if (url.startsWith('/api/jobs')) {jobs++;res.writeHead(400);return res.end()}
    if (url === '/list') return res.end('#EXTM3U\n'+clips.map((_,i)=>'#EXTINF:1,\n/'+i+'.ts').join('\n')+'\n#EXT-X-ENDLIST')
    if (url === '/2.ts' && !tsRetry++) {res.writeHead(503);return res.end()}
    if (url.endsWith('.ts')) return setTimeout(()=>res.end(clips[+url[1]]), 80 - 15*Number(url[1]))
    const range = req.headers.range?.match(/bytes=(\d+)-(\d+)/)
    requests.push(url)
    res.setHeader('Content-Type','video/mp4')
    res.setHeader('ETag','"v1"')
    if (url === '/no-range' || !range) return res.end(body)
    const start = +range[1], end = Math.min(+range[2],body.length-1)
    if (url === '/data' && start === 3*block && !rangeRetry++) {res.writeHead(503);return res.end()}
    busy++
    peak = Math.max(peak,busy)
    res.once('close',()=>busy--)
    res.setHeader('Content-Range','bytes '+(url === '/bad-range' && start ? 0 : start)+'-'+end+'/'+body.length)
    res.writeHead(206)
    setTimeout(()=>res.end(body.subarray(start,end+1)),url==='/slow' ? 1200 : 100-start/block*9)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const endpoint = 'http://127.0.0.1:'+server.address().port
  const media = path.join(ext,'media.js')
  fs.writeFileSync(media,fs.readFileSync(media,'utf8').replace('const u = new URL(value)',
    "const u = new URL(value); if (u.origin === '"+endpoint+"') return u"))
  const ctx = await chromium.launchPersistentContext(profile,{channel:process.env.TEST_EDGE ? 'msedge' : 'chromium',
    headless:true,args:['--disable-extensions-except='+ext,'--load-extension='+ext]})
  try {
    const session = await ctx.browser().newBrowserCDPSession()
    await session.send('Browser.setDownloadBehavior',{behavior:'default'})
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker',{timeout:15000})
    const base = 'chrome-extension://'+new URL(worker.url()).host
    await worker.evaluate(endpoint => chrome.storage.local.set({connection:{endpoint,token:'test'}}),endpoint)
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror',err=>errors.push(err.message))
    await page.goto(base+'/manager.html')
    await expect(page.locator('#empty')).toBeVisible()
    await page.click('#preferences')
    await page.selectOption('#parallel','1')
    await page.selectOption('#threads','4')
    await page.click('#form .primary')
    const list = () => page.evaluate(async()=> (await chrome.storage.local.get('jobs')).jobs || [])
    const start = async (title,paths) => {
      const r = await page.evaluate(({endpoint,title,paths})=>chrome.runtime.sendMessage({
        action:'begin',title,site:'测试站',url:endpoint+'/player',row:{key:'1080'},range:true,
        items:paths.map((p,i)=>({id:String(i),kind:p==='/list'?'hls':'file',audio:i>0,label:i?'音频':'视频',
          ext:i?'m4a':'mp4',url:endpoint+p,size:p==='/list'?0:12583063}))
      }),{endpoint,title,paths})
      expect(r.error).toBeUndefined()
    }
    await start('云海与日出',['/data','/no-range'])
    await start('山间溪流',['/bad-range'])
    await expect.poll(async()=> (await list())[1].stage).toBe('queued')
    await expect.poll(async()=>requests.includes('/no-range') && requests.includes('/data')).toBeTruthy()
    await page.screenshot({path:t.outputPath('queue.png')})
    await expect.poll(async()=> (await list()).map(t=>t.stage),{timeout:25000}).toEqual(['done','done'])
    expect(peak).toBeGreaterThan(1)
    expect(rangeRetry).toBe(2)
    expect(requests.filter(url=>url==='/no-range')).toHaveLength(1)
    const check = (file, expected) => expect(fs.readFileSync(path.join(dir,'ClipHarbor',file)).equals(expected),file).toBeTruthy()
    check('云海与日出/云海与日出.mp4',body)
    check('云海与日出/云海与日出.m4a',body)
    check('山间溪流.mp4',body)
    await start('清单',['/list'])
    await expect.poll(async()=> (await list())[2].stage,{timeout:12000}).toBe('done')
    expect(tsRetry).toBe(2)
    check('清单.ts',Buffer.concat(clips))
    await start('取消样例',['/slow'])
    await page.getByText('取消任务').first().click()
    await expect.poll(async()=> (await list()).at(-1).stage).toBe('cancelled')
    await page.getByRole('button',{name:'重试',exact:true}).click()
    await expect.poll(async()=> (await list()).at(-1).stage,{timeout:12000}).toBe('done')
    check('取消样例.mp4',body)
    expect(parsing).toBe(1)
    await page.click('#preferences')
    await page.selectOption('#parallel','2')
    await page.click('#form .primary')
    await start('并发一',['/slow'])
    await start('并发二',['/slow'])
    expect((await list()).slice(-2).map(t=>t.stage)).toEqual(['running','running'])
    for (const t of (await list()).slice(-2)) await page.evaluate(uid => chrome.runtime.sendMessage({action:'cancel',uid}), t.uid)
    await page.click('[data-key="done"]')
    await expect(page.locator('article')).toHaveCount(4)
    await page.fill('#search','云海')
    await expect(page.locator('article')).toHaveCount(1)
    await page.fill('#search','')
    await page.click('[data-key="all"]')
    await page.screenshot({path:t.outputPath('manager.png')})
    const player = await ctx.newPage()
    await player.goto(endpoint+'/player')
    await player.hover('video')
    const host = player.locator('clipharbor-button')
    await expect(host).toBeVisible()
    expect(parsing).toBe(1)
    const opened = ctx.waitForEvent('page')
    await host.click()
    const popup = await opened
    await expect(popup.locator('#title')).toHaveText('暮色中的山谷')
    expect(parsing).toBe(2)
    expect(jobs).toBe(0)
    expect(errors).toEqual([])
    page.once('dialog', dialog => dialog.accept())
    await page.click('#clear')
    await expect(page.locator('#empty')).toBeVisible()
    check('清单.ts',Buffer.concat(clips))
  } finally { await ctx.close(); server.close() }
})
