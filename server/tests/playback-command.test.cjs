const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const routes = new Map();
const express = () => ({use(){}, get(p,...h){routes.set('GET '+p,h)}, post(p,...h){routes.set('POST '+p,h)}, listen(){}});
express.json = express.static = () => () => {};
const server = { require: n => n==='express'?express:n==='cors'?()=>()=>{}:require(n), process:{env:{CINEISLE_DATA_FILE:'/tmp/cineisle-test-no-file.json',CINEISLE_TOKEN:'test-token',CINEISLE_ROOM_RECOVERY_JSON:JSON.stringify({id:'REC123',title:'Recovered test room',messages:[{text:'preserved'}],context:{playbackCommand:{id:'expired'}}})},cwd:()=>process.cwd()}, __dirname:path.resolve(__dirname,'..'), console, setTimeout:()=>1, clearTimeout(){}, Buffer };
vm.createContext(server);
vm.runInContext(fs.readFileSync(path.join(__dirname,'../server.js'),'utf8')+'\n globalThis.test = {ensure, setPlaybackCommand, pub};',server);
const recovered=server.test.ensure('REC123');
assert.equal(recovered.title,'Recovered test room');
assert.equal(recovered.messages[0].text,'preserved');
assert.equal(recovered.context.playbackCommand,null);
const r=server.test.ensure('TESTROOM');
r.duration=16.02;
function http(method, route, body={}, token='test-token') {
 let status=200, result; const req={params:{id:r.id},body,headers:{authorization:'Bearer '+token},get(){return ''}};
 const res={status(n){status=n;return this},json(x){result=x;return this}};
 const handlers=routes.get(method+' /api/rooms/:id'+route); assert(handlers,route);
 let ix=0; const next=()=>handlers[ix++](req,res,next); next();
 return {status,result};
}
class Video extends EventTarget {
 constructor(){super();this.src='blob:test';this.duration=16.02;this.readyState=4;this.networkState=1;this.paused=true;this._time=2.5;this.seeking=false}
 get currentTime(){return this._time}
 set currentTime(v){this._time=v;this.seeking=true;queueMicrotask(()=>{this.seeking=false;this.dispatchEvent(new Event('seeked'))})}
 async play(){this.paused=false}
 pause(){this.paused=true}
}
const video=new Video(); let ackCalls=0, failNextAck=false;
const elements=new Map([['video',video]]);
const ctx={console,Date,Math,crypto:{randomUUID:()=> 'test-client'},document:{getElementById(id){if(!elements.has(id))elements.set(id,{textContent:''});return elements.get(id)}},navigator:{},setTimeout,clearTimeout,fetch:async (url,opt)=>{
 const route=new URL(url).pathname.replace('/api/rooms/TESTROOM',''); const body=JSON.parse(opt.body||'{}');
 if(route==='/playback-ack'){ackCalls++;if(failNextAck){failNextAck=false;throw Error('temporary network failure')}}
 const res=http(opt.method,route,body); return {ok:res.status<400,status:res.status,text:async()=>JSON.stringify(res.result)};
}};
vm.createContext(ctx);
const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8').replace(/  bindTabs\(\);\n  bindEvents\(\);\n  loadSettings\(\);\n  if \(state.roomId\) enterRoom\(state.roomId, null\);/,'  globalThis.test = {state, applyRemotePlayback};');
vm.runInContext(source,ctx);
Object.assign(ctx.test.state,{serverUrl:'https://test.invalid',token:'test-token',roomId:r.id,name:'test'});
async function execute(action,fields={}) {
 const cmd=server.test.setPlaybackCommand(r,fields,action);
 const before={currentTime:r.currentTime,paused:r.paused};
 http('POST','/context',{actor:'old-observation',clientId:'test-client',currentTime:0,paused:!before.paused});
 assert.equal(r.currentTime,before.currentTime,'stale context cannot overwrite command');
 assert.equal(r.paused,before.paused);
 await ctx.test.applyRemotePlayback(server.test.pub(r));
 const ack=r.context.playbackCommandAck;
 assert.equal(ack.commandId,cmd.id);assert.equal(ack.ok,true);assert.equal(ack.paused,video.paused);
 return cmd;
}
(async()=>{
 const seek=await execute('seek',{currentTime:10,paused:true});assert.equal(video.currentTime,10);
 const count=ackCalls;await ctx.test.applyRemotePlayback(server.test.pub(r));assert.equal(ackCalls,count,'dedup');
 await execute('play');assert.equal(video.paused,false);
 await execute('pause');assert.equal(video.paused,true);
 assert.equal(http('POST','/playback-ack',{commandId:seek.id,clientId:'test-client',paused:true,currentTime:10}).status,409);
 assert.equal(http('POST','/playback-ack',{commandId:r.context.playbackCommand.id},'wrong').status,403);
 const retry=server.test.setPlaybackCommand(r,{currentTime:4,paused:true},'seek');
 failNextAck=true;await ctx.test.applyRemotePlayback(server.test.pub(r));assert.equal(video.currentTime,4);assert.equal(r.context.playbackCommandAck,null);
 await ctx.test.applyRemotePlayback(server.test.pub(r));assert.equal(r.context.playbackCommandAck.commandId,retry.id);assert.equal(r.context.playbackCommandAck.ok,true);
 const wrong=server.test.setPlaybackCommand(r,{currentTime:6,paused:true},'seek');
 const invalid=http('POST','/playback-ack',{commandId:wrong.id,clientId:'test-client',currentTime:0,paused:true,ok:true});
 assert.equal(invalid.result.ack.ok,false);
 assert.ok(server.test.pub(r).members.some(m=>m.id==='test-client'));
 console.log('PASS: seek/play/pause matching ACK, stale context guard, dedup, ACK retry, stale ID, token guard, invalid position, membership, isolated room recovery');
})().catch(e=>{console.error(e);process.exitCode=1});
