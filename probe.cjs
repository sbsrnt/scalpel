if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted'||process.platform!=='win32') throw Error('Disposable GitHub Windows runner only')
const {spawn}=require('node:child_process')
const {join}=require('node:path')
const fs=require('node:fs')
const helper=fs.readFileSync('bridge/src/main/update/apply-package.ps1','utf8').replace(/\r\n/g,'\n')
const script=helper.split('try {')[0]+
  '\n[IO.File]::WriteAllText($env:SCALPEL_DATA, $root)\nexit 0\n'+helper.slice(helper.indexOf('try {'))
const cwd=fs.mkdtempSync(join(process.env.RUNNER_TEMP,"O'Brien [probe] "))
const cmd='powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command '
const entries=[
  ['direct','powershell.exe',['-NoProfile','-NonInteractive','-Command',script]],
  ['psstdio','powershell.exe',['-NoProfile','-NonInteractive','-Command',script],false,true],
  ['normal','powershell.exe',['-NoProfile','-NonInteractive','-Command',script],true],
  ['wrap','cmd.exe',['/d','/c',cmd+'"& ([scriptblock]::Create($env:SCALPEL_HELPER))"']],
  ['literal','cmd.exe',['/d','/c',cmd+'"%SCALPEL_HELPER%"']],
  ['stdin','cmd.exe',['/d','/c',cmd+'- < input.ps1']],
]
fs.writeFileSync(join(cwd,'input.ps1'),'& {\r\n'+script+'\r\n}\r\n\r\n')
for(const [id,exe,args,attached,stdio] of entries) {
  const file=join(cwd,id)
  const err=fs.openSync(file+'.log','w')
  const proc=spawn(exe,args,{cwd,detached:!attached,windowsVerbatimArguments:exe==='cmd.exe',windowsHide:true,stdio:stdio?['ignore',err,err]:'ignore',env:{...process.env,SCALPEL_HELPER:script,SCALPEL_PARENT:'999999999',SCALPEL_EXE:join(cwd,'Scalpel.exe'),SCALPEL_DATA:file}})
  proc.on('close',code=>console.log(id,code,fs.existsSync(file)?fs.readFileSync(file,'utf8'):'no result',fs.readFileSync(file+'.log','utf8').slice(0,200)))
}
