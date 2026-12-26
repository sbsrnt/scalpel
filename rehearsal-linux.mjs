// Isolated GitHub runner only, with a temporary X server and throwaway profile.
import {execFileSync,spawn} from 'node:child_process'
import {createServer} from 'node:http'
import {createHash} from 'node:crypto'
import {readFileSync,writeFileSync,mkdtempSync,existsSync,createReadStream,copyFileSync,chmodSync,statSync} from 'node:fs'
import {join,basename} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import assert from 'node:assert/strict'
assert.equal(process.platform,'linux')
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
const dir=mkdtempSync(join(process.env.RUNNER_TEMP,'linux-scalpel-'))
const image=join(dir,'Test Scalpel-1.1.1.AppImage')
const result=join(dir,'result.json')
const base='http://127.0.0.1:45737'
const main='out/main/index.js'
const build=readFileSync(main,'utf8').replaceAll('https://api.github.com/repos/scalpelpoe/scalpel/releases',base+'/releases').replaceAll('https://github.com/scalpelpoe/scalpel',base)
const start=()=>{
  const {app,BrowserWindow}=require('electron')
  console.log('fixture',app.getVersion(),process.env.APPIMAGE,process.argv)
  app.whenReady().then(()=>{
    if(app.getVersion()==='1.1.2'){
      setTimeout(()=>{
        require('node:fs').writeFileSync(process.env.TEST_RESULT,JSON.stringify({version:app.getVersion(),args:process.argv,path:process.env.APPIMAGE}))
        app.quit()
      },3000)
      return
    }
    const timer=setInterval(async()=>{
      const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('app.html'))
      if (!win) return
      const step=await win.webContents.executeJavaScript("(()=>{const b=[...document.querySelectorAll('button')].find(x=> x.textContent==='Update'||x.textContent==='Restart'||x.textContent==='View release');if(!b||b.disabled)return; const text=b.textContent; if(text!=='View release')b.click();return text})()")
      if(step) console.log('Banner',step)
      if(step==='View release'||step==='Restart') clearInterval(timer)
    },400)
  })
}
writeFileSync(main,build+'\n;('+start.toString()+')()\n')
for(const version of ['1.1.1','1.1.2']){
  execFileSync('node',['node_modules/electron-builder/cli.js','--linux','AppImage','--x64','--publish','never','--config.extraMetadata.version='+version],{stdio:'inherit'})
  if(version==='1.1.1') {copyFileSync('dist/Scalpel.AppImage',image);chmodSync(image,0o755)}
}
const names=['latest-linux.yml','Scalpel.AppImage']
const prefix='/releases/download/v1.1.2/'
const release={tag_name:'v1.1.2',assets:names.map(name=>({name,browser_download_url:base+prefix+name}))}
const server=createServer((req,res)=>{
  const path=req.url.split('?')[0]
  if(path==='/releases/latest') return res.end(JSON.stringify(release))
  const name=basename(path)
  if(!names.includes(name)||!path.startsWith(prefix)){res.writeHead(404);res.end();return}
  const file=join('dist',name)
  const size=statSync(file).size
  const range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/)
  if(range){
    const from=Number(range[1]),to=range[2]?Number(range[2]):size-1
    res.writeHead(206,{'Content-Range':'bytes '+from+'-'+to+'/'+size,'Content-Length':to-from+1,'Accept-Ranges':'bytes'})
    createReadStream(file,{start:from,end:to}).pipe(res)
  }else{
    console.log('request',path)
    res.writeHead(200,{'Content-Length':size})
    createReadStream(file).pipe(res)
  }
})
await new Promise(r=>server.listen(45737,'127.0.0.1',r))
const env={...process.env,HOME:dir,XDG_CONFIG_HOME:join(dir,'config'),XDG_CACHE_HOME:join(dir,'cache'),XDG_DATA_HOME:join(dir,'data'),TEST_RESULT:result,APPIMAGE_EXTRACT_AND_RUN:'1'}
const old=spawn(image,['--ozone-platform=x11','--scalpel-check=keep-me'],{env,stdio:'inherit'})
old.on('exit',(code,sig)=>console.log('old app exit',code,sig))
for(let i=0;i<200&&!existsSync(result);i++)await sleep(500)
server.close()
assert(existsSync(result),'new AppImage restarted')
const after=JSON.parse(readFileSync(result,'utf8'))
assert.equal(after.version,'1.1.2')
assert.equal(after.path,image)
assert(after.args.includes('--ozone-platform=x11'))
assert(after.args.includes('--scalpel-check=keep-me'))
const digest=path=>createHash('sha512').update(readFileSync(path)).digest('hex')
assert.equal(digest(image),digest('dist/Scalpel.AppImage'))
console.log('PASS updated AppImage retained custom filename and launch flags',after)
