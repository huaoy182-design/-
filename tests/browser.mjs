import {spawn} from 'node:child_process';
import http from 'node:http';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join,extname,sep} from 'node:path';
import {once} from 'node:events';
import {existsSync} from 'node:fs';

const browser = process.env.ATLAS_BROWSER || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(path => existsSync(path));
if (!browser) throw Error('请用 ATLAS_BROWSER 指定 Chrome 或 Edge 可执行文件的绝对路径');
if (typeof WebSocket === 'undefined') throw Error('浏览器回归需要 Node.js 22.4 或更高版本');

const server=http.createServer(async(req,res)=>{
 try {
 const file=resolve('.'+new URL(req.url,'http://localhost').pathname);
 if(!file.startsWith(process.cwd()+sep)||!/\.(html|mjs|js|css|svg)$/.test(file))throw 0;
 const buf=await readFile(file);
 res.writeHead(200,{'Content-Type':({'.js':'application/javascript','.mjs':'application/javascript','.svg':'image/svg+xml','.html':'text/html','.css':'text/css'})[extname(file)]+';charset=utf-8'});res.end(buf);
 }catch{res.writeHead(404); res.end()}
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const home='http://127.0.0.1:'+server.address().port+'/tests/preview.html';
const dir=await mkdtemp(join(tmpdir(),'PsycheAtlas-'));
const b=spawn(browser,['--headless','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-gpu','--disable-crash-reporter','--disable-breakpad','--user-data-dir='+dir,'--remote-debugging-port=0','about:blank'],{windowsHide:true});
const timer=setTimeout(()=>{console.error('Browser timeout');b.kill();process.exitCode=1;server.close();sock?.close()},60000);
let sock;
try{
const port=await new Promise((resolve,reject)=>{
 b.stderr.on('data', c=>{const msg=String(c);const m=msg.match(/DevTools listening on ws:\/\/127.0.0.1:(\d+)/);if(m)resolve(m[1]);});
 b.on('exit',code=>reject(Error('Browser exit '+code)));
});
const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
const page=pages.find(p=>p.type==='page' && p.url==='about:blank');
sock=new WebSocket(page.webSocketDebuggerUrl);
await once(sock,'open');
let seq=0, tasks=new Map();
const errors=[];
sock.onmessage=(msg)=>{
 const x=JSON.parse(msg.data);
 if(x.id){const next=tasks.get(x.id); tasks.delete(x.id); if(x.error)next.reject(x.error);else next.resolve(x.result);}
 if(x.method==='Runtime.exceptionThrown'||x.method==='Runtime.consoleAPICalled'&&['warning','error'].includes(x.params.type)){
 const desc=x.params.exceptionDetails?.exception?.description||x.params.args.map(a=>a.value||a.description).join(' '); console.log('ERR',desc);errors.push(desc);
 }
};
const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;tasks.set(id,{resolve,reject});sock.send(JSON.stringify({id,method,params}))});
const wait=n=>new Promise(r=>setTimeout(r,n));
const ev=async(expression)=>{const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description);return result.result.value;};
const size=async(width,height)=>{await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<820});await wait(120)};
const click=async(sel)=>{await ev('document.querySelector('+JSON.stringify(sel)+').click()');await wait(80)};
const until=async(expr)=>{for(let i=0;i<60;i++){if(await ev(expr))return;await wait(80)}throw Error('timeout '+expr)};
await call('Page.enable');await call('Runtime.enable');
await size(1366,920);
await call('Page.navigate',{url:home});
await until('window.previewReady');
await size(390,844);
await click('[aria-label=返回名录]');
await click('.pa-char-tile');
await click('[data-tab=narr5p]');
await click('[aria-label=返回名录]');
await click('[aria-label=设置]');
await (await import('./flow.mjs')).default({ev,click,size,wait,until,call,errors});
if(errors.length)throw Error('Browser errors '+errors.length);
await call('Browser.close');
} finally {
  clearTimeout(timer);
  server.close();
  if (sock?.readyState === 1) sock.close();
  if (b.exitCode === null && !b.signalCode) {
    const stop = setTimeout(() => b.kill(), 1500);
    await once(b, 'exit');
    clearTimeout(stop);
  }
  // Only the uniquely created, isolated test profile belongs to this run.
  await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
}
