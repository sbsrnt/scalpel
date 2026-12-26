import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, existsSync, statSync, readFileSync, writeFileSync, createReadStream, readdirSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.platform !== 'win32') throw Error('Disposable GitHub Windows runner only')
const require = createRequire(resolve('target/package.json'))
const { _electron } = require('@playwright/test')
const asar = require('@electron/asar')
const installed = process.argv[2] === 'installer'
const dir = join(process.env.RUNNER_TEMP, "O'Brien [migration]", 'Scalpel')
const exe = join(dir,'Scalpel.exe')
const data = join(process.env.APPDATA,'scalpel')
const json = path=>JSON.parse(readFileSync(path,'utf8'))
const sha = path=>createHash('sha512').update(readFileSync(path)).digest('base64')
const current = resolve('target/dist/v1.1.2')
const manifest = json(join(current,'manifest-v2.json'))
const expectedPackage = installed ? 'Scalpel-Setup.exe' : 'Scalpel-Portable.zip'
const base = 'http://127.0.0.1:45737'
const files = ['manifest.json','manifest-v2.json','app.asar','app-v2.asar','app-v2.asar.unpacked.zip','Scalpel-Setup.exe','Scalpel-Portable.zip']
const assets = files.map(name=>({name,browser_download_url:base+'/releases/download/v1.1.2/'+name}))
const release = {tag_name:'v1.1.2',prerelease:false,assets}
const requests=[]
const server=createServer((req,res)=>{
  console.log('GET',req.url)
  requests.push(req.url)
  if (req.url==='/releases/latest'||req.url==='/releases') return res.end(JSON.stringify(req.url.endsWith('latest')?release:[release]))
  const file=basename(req.url)
  if(!files.includes(file)){res.writeHead(404);res.end();return}
  const path=join(file.startsWith('Scalpel-')?'target/dist':current,file)
  res.writeHead(200,{'Content-Length':statSync(path).size})
  createReadStream(path).pipe(res)
})
await new Promise(r=>server.listen(45737,'127.0.0.1',r))
const ps=command=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',env:{...process.env,SCALPEL_TEST_DEST:dir}}).trim()
const timeout=async(name,fn,seconds=50)=>{
  for(let i=0;i<seconds*2;i++){if(await fn()){console.log('PASS',name);return}await sleep(500)}
  throw Error('Timeout: '+name)
}
try {
  assert(!existsSync(data),'requires a fresh VM')
  mkdirSync(data,{recursive:true})
  const config={onboardingCompleted:true,startInTray:false,updateChannel:'stable',poeVersion:1,migrationSentinel:'settings retained'}
  writeFileSync(join(data,'config.json'),JSON.stringify(config))
  for(const name of ['profiles','plugins','filters']){
    mkdirSync(join(data,name),{recursive:true})
    writeFileSync(join(data,name,'migration-check.txt'),name)
  }
  mkdirSync(dir,{recursive:true})
  if(installed) execFileSync(resolve(expectedPackage),['/S','/currentuser','/D='+dir],{timeout:100000})
  else ps("Expand-Archive -LiteralPath 'Scalpel-Portable.zip' -DestinationPath $env:SCALPEL_TEST_DEST")
  console.log('Original install files',readdirSync(dir))
  assert(existsSync(exe))
  const old=await _electron.launch({executablePath:exe,timeout:60000})
  const before=await old.evaluate(({app},url)=>{
    const original=globalThis.fetch
    globalThis.fetch=(input,...args)=>original(typeof input==='string'?input.replace('https://api.github.com/repos/scalpelpoe/scalpel/releases',url+'/releases'):input,...args)
    return [app.getVersion(),process.versions.electron,app.getPath('userData')]
  },base)
  console.log('Published app',before)
  assert.equal(before[0],installed?'1.1.0':'1.1.1-rc1')
  assert.equal(before[1],'32.3.3')
  assert.equal(before[2].toLowerCase(),data.toLowerCase())
  const win=await old.firstWindow()
  await timeout('bridge offered',()=>win.evaluate(async()=> (await window.api?.getUpdateState())?.updateVersion==='1.1.1').catch(()=>false),90)
  await win.evaluate(()=>window.api.downloadUpdate())
  assert.equal((await win.evaluate(()=>window.api.getUpdateState())).updateReady,true)
  const closed=old.waitForEvent('close',{timeout:30000})
  win.evaluate(()=>window.api.installUpdate()).catch(()=>{})
  await closed
  console.log('Published client exited, waiting for the automatic handoff')
  await timeout('bridge fetched '+expectedPackage,()=>requests.some(url=>url.endsWith(expectedPackage)),95)
  await timeout('new app confirmed full package on startup',()=>{
    if(existsSync(join(data,'runtime-update-error.log')))throw Error(readFileSync(join(data,'runtime-update-error.log'),'utf8'))
    try{return json(join(data,'install-manifest.json')).version===manifest.version}catch{return false}
  },160)
  assert.equal(json(join(data,'install-manifest.json')).electronVersion,manifest.electronVersion)
  assert.equal(sha(exe),sha('target/dist/win-unpacked/Scalpel.exe'))
  assert.equal(asar.extractFile(join(dir,'resources/app.asar'),'package.json').includes('1.1.2'),true)
  assert.equal(json(join(data,'config.json')).migrationSentinel,config.migrationSentinel)
  for(const name of ['profiles','plugins','filters'])assert.equal(readFileSync(join(data,name,'migration-check.txt'),'utf8'),name)
  assert.equal(requests.filter(url=>url.includes('app-v2.asar')).length,0)
  console.log('PASS',before[0],'=> 1.1.1 => 1.1.2 Electron',manifest.electronVersion,'profile intact')
  process.exit(0)
} catch(e) {
  console.error(e)
  for(const file of ['runtime-update-error.log','install-manifest.json','runtime-update.json','just-updated.json']){
    if(existsSync(join(data,file)))console.log(file,readFileSync(join(data,file),'utf8').slice(0,600))
  }
  if(existsSync(data))console.log('Profile files',readdirSync(data))
  process.exit(1)
}
