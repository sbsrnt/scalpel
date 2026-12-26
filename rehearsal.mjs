import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, existsSync, statSync, readFileSync, writeFileSync, createReadStream, readdirSync, symlinkSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.platform !== 'win32') throw Error('Disposable GitHub Windows runner only')
const require = createRequire(resolve('target/package.json'))
const { _electron } = require('@playwright/test')
const installed = process.argv[2] === 'installer'
let dir = join(process.env.RUNNER_TEMP, "O'Brien [migration]", 'Scalpel')
const data = join(process.env.APPDATA,'scalpel')
const json = path=>JSON.parse(readFileSync(path,'utf8'))
const sha = path=>createHash('sha512').update(readFileSync(path)).digest('base64')
const current = resolve('target/dist')
const manifest = {version:'1.1.2',electronVersion:'45.8.2'}
const expectedPackage = installed ? 'Scalpel-Setup.exe' : 'Scalpel-Portable.zip'
const base = 'http://127.0.0.1:45737'
// Simulate the candidate cutoff only in this isolated rehearsal.
const fixture=join(current,'manifest.json')
const bridge=json(fixture)
bridge.brickedReleases=bridge.brickedReleases.map(v=>v==='<1.1.0'?'<1.0.9':v)
writeFileSync(fixture,JSON.stringify(bridge))
const files = ['manifest.json','latest.yml','app.asar','Scalpel-Setup.exe.blockmap','Scalpel-Setup.exe','Scalpel-Portable.zip']
const assets = files.map(name=>({name,browser_download_url:base+'/releases/download/v1.1.2/'+name,size:statSync(join(current,name)).size,digest:'sha256:'+createHash('sha256').update(readFileSync(join(current,name))).digest('hex')}))
const release = {tag_name:'v1.1.2',prerelease:false,assets}
const requests=[]
const server=createServer((req,res)=>{
  req.url=req.url.split('?')[0]
  console.log('GET',req.url)
  requests.push(req.url)
  if (req.url==='/releases/latest'||req.url==='/releases') return res.end(JSON.stringify(req.url.endsWith('latest')?release:[release]))
  const file=basename(req.url)
  if(!files.includes(file)||!req.url.startsWith('/releases/download/v1.1.2/')){res.writeHead(404);res.end();return}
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
  if(installed) {
    execFileSync(resolve(expectedPackage),['/S','/currentuser','/D='+dir],{timeout:100000})
    dir=ps("[Microsoft.Win32.Registry]::GetValue('HKEY_CURRENT_USER\\Software\\a99093c7-04bb-58f2-a4f0-7b025320002d','InstallLocation','')")
    assert(dir, 'Setup registered per-user install location')
  } else ps("Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path -LiteralPath 'Scalpel-Portable.zip').Path, $env:SCALPEL_TEST_DEST)")
  const exe=join(dir,'Scalpel.exe')
  console.log('Test root:',dir)
  console.log('Original install files',readdirSync(dir))
  assert(existsSync(exe))
  const originalExe = sha(exe)
  // Give the original updater a Windows profile path with the problem characters.
  // Restarts without test flags still use the same files via the normal location.
  const profileAlias=join(process.env.RUNNER_TEMP,"O'Brien [migration]",'profile')
  symlinkSync(data,profileAlias,'junction')
  const old=await _electron.launch({executablePath:exe,timeout:60000})
  old.on('console',msg=>{if(msg.text().includes('[Updater]')) console.log(msg.text())})
  const before=await old.evaluate(({app},{url,profileAlias})=>{
    app.setPath('userData',profileAlias)
    const original=globalThis.fetch
    globalThis.fetch=(input,...args)=>original(typeof input==='string'?input.replace('https://api.github.com/repos/scalpelpoe/scalpel/releases',url+'/releases'):input,...args)
    return [app.getVersion(),process.versions.electron,app.getPath('userData')]
  },{url:base,profileAlias})
  console.log('Published app',before)
  assert.equal(before[0],process.argv[3].slice(1))
  assert.equal(before[1],'32.3.3')
  assert.equal(before[2].toLowerCase(),profileAlias.toLowerCase())
  let win
  await timeout('bridge offered',async()=>{
    for (const page of old.windows()) {
      if(await page.evaluate(async()=> (await window.api?.getUpdateState())?.updateVersion==='1.1.1').catch(()=>false)){
        win=page
        return true
      }
    }
    return false
  },90)
  assert.equal((await win.evaluate(()=>window.api.getUpdateState())).brickedRelease,null)
  await win.evaluate(()=>window.api.downloadUpdate())
  assert.equal((await win.evaluate(()=>window.api.getUpdateState())).updateReady,true)
  // The restarted app can inherit Playwright's pipes. The original process
  // exits before those streams close, so check the process itself.
  const original=old.process()
  win.evaluate(()=>window.api.installUpdate()).catch(()=>{})
  await timeout('published client exited',()=>original.exitCode!==null,30)
  assert.equal(original.exitCode,0)
  await timeout('bridge fetched '+expectedPackage,()=>requests.some(url=>url.endsWith(expectedPackage)),95)
  let tick=0
  await timeout('new app confirmed full package on startup',()=>{
    const bridgeLog=join(process.env.RUNNER_TEMP,'bridge.log')
    if(existsSync(bridgeLog)){
      const failure=readFileSync(bridgeLog,'utf8').split('\n').find(line=>/\[Updater\] (Installation|Download) failed/.test(line))
      if(failure) throw Error(failure)
    }
    if (++tick%30===0) {
      console.log('Waiting for confirmation',tick/2,'s',ps("Get-Process -Name Scalpel,Scalpel-Setup,powershell -ErrorAction SilentlyContinue | Select-Object ProcessName,Id,Path | Out-String; exit 0"))
      console.log('Current build',existsSync(exe)?ps("[Diagnostics.FileVersionInfo]::GetVersionInfo([IO.Path]::Combine($env:SCALPEL_TEST_DEST,'Scalpel.exe')).FileVersion"):'no exe')
    }
    if(existsSync(join(data,'runtime-update-error.log')))throw Error(readFileSync(join(data,'runtime-update-error.log'),'utf8'))
    try{return json(join(data,'started.json')).version===manifest.version}catch{return false}
  },160)
  assert.equal(json(join(data,'started.json')).electronVersion,manifest.electronVersion)
  assert(!existsSync(join(data,'just-updated.json')))
  assert.equal(sha(exe),sha('target/dist/win-unpacked/Scalpel.exe'))
  assert.equal(sha(join(dir,'resources/app.asar')),sha('target/dist/win-unpacked/resources/app.asar'))
  assert.equal(json(join(data,'config.json')).migrationSentinel,config.migrationSentinel)
  for(const name of ['profiles','plugins','filters'])assert.equal(readFileSync(join(data,name,'migration-check.txt'),'utf8'),name)
  assert.equal(requests.filter(url=>url.includes('app-v2.asar')).length,0)
  if(installed) {
    assert(requests.includes('/releases/download/v1.1.2/latest.yml'))
    assert(existsSync(join(dir,'Uninstall Scalpel.exe')))
    console.log('PASS Setup preserved the installation directory and uninstaller')
  } else {
    const parent=resolve(dir,'..')
    const backups=readdirSync(parent).filter(n=>n.startsWith('Scalpel.previous-'))
    assert.equal(backups.length,1)
    assert.equal(sha(join(parent,backups[0],'Scalpel.exe')),originalExe)
    console.log('PASS original portable executable retained in sibling backup')
  }
  console.log('PASS',before[0],'=> 1.1.1 => 1.1.2 Electron',manifest.electronVersion,'profile intact')
  process.exit(0)
} catch(e) {
  console.error(e)
  const bridgeLog=join(process.env.RUNNER_TEMP,'bridge.log')
  if(existsSync(bridgeLog))console.log('Updater diagnostics',readFileSync(bridgeLog,'utf8').split('\n').filter(l=>/updater|download|portable|app-update|\.yml/i.test(l)).join('\n').slice(-1550))
  for(const file of ['runtime-update-error.log','install-manifest.json','runtime-update.json','just-updated.json']){
    if(existsSync(join(data,file)))console.log(file,readFileSync(join(data,file),'utf8').slice(0,600))
  }
  if(existsSync(data))console.log('Profile files',readdirSync(data))
  const stage=join(data,'update-staging')
  if(existsSync(stage))console.log('Staged files',readdirSync(stage,{recursive:true}).slice(0,20))
  const rootExe=join(dir,'Scalpel.exe')
  for(const file of ['Scalpel.exe','resources/app.asar']) {
    console.log(file,existsSync(join(dir,file))?sha(join(dir,file))===sha(join('target/dist/win-unpacked',file))?'new':'old':'missing')
  }
  if(existsSync(rootExe)) console.log('Sibling directories',readdirSync(resolve(dir,'..')).filter(n=>n.startsWith('Scalpel')))
  const diag=join(data,'diagnostics')
  if(existsSync(diag))console.log('Diagnostics files',readdirSync(diag,{recursive:true}).slice(-10))
  process.exit(1)
}
