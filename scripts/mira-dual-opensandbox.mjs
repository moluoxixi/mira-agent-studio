// Mira 2 x OpenSandbox + real DSH, stock vs local A2A. Isolated CI proof only. Run with Node 24 from the pinned repo root.
// Does not touch tracked files or use a deployed Mira host. All accounts/data are synthetic.
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
const approvedSocket=process.env.MIRA_DOCKER_HOST || process.env.DOCKER_HOST
for (const k of Object.keys(process.env)) if (/^(MIRA_|RESPONSES_|OTEL_)/.test(k)) delete process.env[k]
if(approvedSocket) {
  assert(/^unix:\/\/\/[^\r\n]+$/.test(approvedSocket),'Only a local Unix Docker socket is supported by Mira')
  process.env.MIRA_DOCKER_HOST=approvedSocket
}
process.env.MIRA_SANDBOX='opensandbox'
process.env.MIRA_SANDBOX_LIMIT='2'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, existsSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const digest=text=>createHash('sha256').update(text).digest('hex')
const commit = 'cc7a5666f2381a4b8c9ed5b56d65ed2e18b44c08'
const blobs = {
  "package-lock.json": "9b4f5163047a9df785647ecd1a3e433d57026f72",
  "server/access.ts": "a3a30591457fa6f4045e14a62159c2175c1e2c51",
  "server/models.ts": "826b757fc0e7059c37bbff79c0757649b3eb5ec6",
  "server/mcp.ts": "b9500f87646f46c4bab0f70dc808ac593207d240",
  "server/store.ts": "5c34981e45d02aa040ba2f50e90c996f5d4b0b0e",
  "server/queue.ts": "275042698bbc0ef1458a99d82969bd3237c41565",
  "server/telemetry.ts": "e41e8912eb1062a000c6deda6e6a022b18037104",
  "server/staff.ts": "cfb1b6de64033a70a55ff3c2537b9434735640b2",
  "server/knowledge.ts": "e59cd7157eb910ec85d875d6d917ff2acb6ed571",
  "server/usage.ts": "6f9e439c8cae7aa0e72a1b3a5a65d1bd4e44db23",
  "shared/types.ts": "beaa21cedc299caa19fe062b321340280aedc42d",
  "shared/staff.ts": "9aee0bdcb4d241761fc6f423f12356f581f0b682",
  "shared/web.ts": "2e56c074bb1ae78ebd988db6167fc8fa2ae1b8b6",
  "tests/web-connectors.test.ts": "8099b605ec7ce0d5854a943123f40a4e6bed395f",
  "server/a2a.ts": "5fb18829f03a25dfb72a4d5b6d26df9be077b254",
  "server/registry.ts": "ea31464826988f2c5410594f34ee5a79fff34849",
  "server/http.ts": "9321fac7dc8534ac01a11cc431b782b866ce0627",
  "server/jobs.ts": "e151eab420ff78e04a3f6a3a0d30dc9aeb2ccbcd",
  "server/core.ts": "f9fc16f8c827e1f46a9d9b807d2a0e39de2da8f2",
  "server/runtime.ts": "30e6fe74fa85e9fdce3a65a2919899703aa98cbd",
  "server/staff-data.ts": "7ff9cf09c779abc2034de4c5d8e571000b79038f",
  "server/staff-policy.ts": "973279a320b20bda77eb2769fed2dd06882fb5db",
  "server/examples.ts": "d6e8233ae69a8221abc0513817ef483e5b0801c7",
  "server/workspace.ts": "4973b99b5ee144e91a77104b7e6aed9bcd01cc56",
  "server/catalog.ts": "beac887ba0ebd7701e8f0b193cc4c3253d247411",
  "server/skills.ts": "e5bd8f94ae61d2d7e6f67edaa1a5e893483a1108",
  "server/records.ts": "e2a5d07ab8f5788f20d1a4b62bbf388d137e4e39",
  "server/oidc.ts": "bab96ba2abd45f182dc25709624baba17503fc55",
  "shared/skill.ts": "0a93dc73b8f8e4472798a21208a0b0a36b151bc6",
  "package.json": "7c5364cc6d7afbef36c032280a93edee57719593",
  "server/controller.ts": "264c5d586779cd6c5e66864738ecb26fc4c658f1",
  "server/sandbox.ts": "82b30975bb2f1027230e6460d02e6aa12866b7ea",
  "server/leases.ts": "c2b3f23e656fdc7f1000e1b94b277e0cd9fcdfc6",
  "scripts/sandbox.ts": "485433f75abdf5273b2783850a2afad182ac891b",
  "deploy/sandbox/Dockerfile": "fd80ee0fb2658852684d1577073206f5a5efae0f",
  "deploy/sandbox/requirements.txt": "192de333bca3fb9e6003fd2eb2ecd4d66333076b",
  "deploy/sandbox/worker.py": "f67a2ae9aede747249bdc316a6d24b7501a1f457",
  "deploy/sandbox/controller.py": "c4495798d53bbfddfa14e4a2843239d1a7f28680",
  "deploy/sandbox/controller.toml": "dc25b232f6d3c613d9b180425dbac189c4c72f6d",
  "deploy/sandbox/cordis.patch.yml": "387aba4eacc5a18df0ab89bbeaab44f4c9671b49",
  "deploy/sandbox/controller-lock.txt": "beacdef87281613eef12a220219e841f9312efc2",
  "tests/isolation.integration.ts": "69b9ce39312b5ff29127178326568b25c0a2ee5b",
  "server/instance.ts": "d16c9e93caf627f7db6dd9bd4cd795bb92493c30"
}
for (const [path, sha] of Object.entries(blobs)) {
  const src = readFileSync(path)
  assert.equal(createHash('sha1').update('blob ' + src.length + '\0').update(src).digest('hex'), sha, path + ': use clean LF sources at pinned commit')
}
const dockerVersion=()=>{
  try {return execFileSync('docker',['version','--format','{{.Server.Version}}'],{encoding:'utf8',timeout:12000,stdio:['ignore','pipe','ignore'],env:{PATH:process.env.PATH,HOME:process.env.HOME,DOCKER_HOST:approvedSocket || ('unix://'+(existsSync(join(process.env.HOME,'.docker/run/docker.sock'))?join(process.env.HOME,'.docker/run/docker.sock'):'/var/run/docker.sock'))}}).trim()}
  catch(e){console.error(JSON.stringify({state:'BLOCKED',stage:'docker version',reason:e.code==='ENOENT'?'Docker CLI missing':'Local Docker daemon unavailable',containersCreated:0,commit,verifiedBlobs:Object.keys(blobs).length}));process.exit(2)}
}
const localVersion=dockerVersion()
const root = (p) => pathToFileURL(resolve(p)).href
const {makeRunner,localDocker,runnerReceipt,controllerBin}=await import(root('server/controller.ts'))
const {dockerEnv}=await import(root('server/sandbox.ts'))
const {host,config}=localDocker()
assert(statSync(host.slice('unix://'.length)).isSocket(),'no local Docker socket')
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe'],env:dockerEnv(host,config)}).trim()
const engine=JSON.parse(docker('info','--format','{{json .}}'))
assert.equal(engine.OSType,'linux')
assert.equal(String(engine.CgroupVersion),'2')
assert(engine.NCPU>=2 && engine.MemTotal>=2*1024**3,'Require at least two CPUs and 2 GiB on the Docker engine')
const environment={docker:localVersion,cgroup:engine.CgroupVersion,cpus:engine.NCPU,memoryBytes:engine.MemTotal}
if(process.argv.includes('--preflight')){
  console.log(JSON.stringify({state:'PRECHECK_ONLY',environment,commit,sourceBlobs:Object.keys(blobs).length,containerRun:false}))
  process.exit(0)
}
assert(existsSync(runnerReceipt) && existsSync(controllerBin),'Run MIRA_SANDBOX=opensandbox node scripts/sandbox.ts --ensure first')
const pinned=JSON.parse(readFileSync(runnerReceipt,'utf8'))
const inputs=['Dockerfile','requirements.txt','cordis.patch.yml','worker.py','controller.py','controller.toml','controller-lock.txt']
assert.equal(digest(JSON.stringify(inputs.map(k=>digest(readFileSync('deploy/sandbox/'+k,'utf8'))))),pinned.revision)
assert.equal(docker('image','inspect',pinned.image,'--format','{{.Id}}'),pinned.image)
assert.equal(docker('image','inspect',pinned.image,'--format','{{index .Config.Labels "io.mira.worker"}}'),'dsh-0.2.3a3-execd-1.1.0')
const sdkVersion=JSON.parse(readFileSync('node_modules/@a2a-js/sdk/package.json', 'utf8')).version
assert.equal(sdkVersion, '1.3.0')
const {Store}=await import(root('server/store.ts'))
const {application:stockApp}=await import(root('server/http.ts'))
const {rpc, readRequest}=await import(root('server/a2a.ts'))
const {canUse,allow,check,AppError}=await import(root('server/core.ts'))
const {SendMessageResponse, Task, TaskState, A2A_PROTOCOL_VERSION}=await import(root('node_modules/@a2a-js/sdk/package.json').replace('/package.json', '/dist/index.js'))
assert.equal(A2A_PROTOCOL_VERSION,'1.0')
const reports=[]
const modeArg=process.argv.find(v=>v.startsWith('--mode='))?.slice(7)
assert(!modeArg || ['stock','local-lease'].includes(modeArg),'unknown mode')
const appURL=root('server/http.ts')+'?mira-poc'
const runtimeURL=root('server/runtime.ts')+'?mira-poc'
const experiments=new WeakMap()
const symbol=Symbol.for('mira-poc-control')
globalThis[symbol]={
  capture(runtime,jobs,store){Object.assign(experiments.get(store),{runtime,jobs})},
  invoke(ctx){return experiments.get(ctx.runtime.store).invoke(ctx)}
}
const hook=registerHooks({
  load(url,context,nextLoad){
    if(url!==appURL && url!==runtimeURL) return nextLoad(url,context)
    let src=readFileSync(new URL(url),'utf8')
    const replace=(from,to)=>{
      assert.equal(src.split(from).length,2, 'unexpected code: '+from)
      src=src.replace(from,to)
    }
    if(url===appURL) {
      replace("from './runtime.ts'", "from './runtime.ts?mira-poc'")
      replace('const jobs = new Jobs(runtime, opts.dispatcher)', 'const jobs = new Jobs(runtime, opts.dispatcher)\n  globalThis[Symbol.for("mira-poc-control")].capture(runtime,jobs,store)')
    } else {
      // The outbound local branch is the only functional change. No edits to stock RPC or Jobs.
      const begin=src.indexOf('          const request = readRequest(payload)')
      const end=src.indexOf("        }\n        step('协作",begin)
      assert(begin>0 && end>begin,'runtime drift')
      src=src.slice(0,begin)+'          reply = await globalThis[Symbol.for("mira-poc-control")].invoke({runtime:this,user,team,me,a,link,payload,run,exec,slots,path,signal,recheck,send,name})\n'+src.slice(end)
    }
    return {format:'module',source:stripTypeScriptTypes(src,{mode:'strip'}),shortCircuit:true}
  }
})
const probeApp=modeArg==='stock'?undefined:(await import(appURL)).application
hook.deregister()
const uid=()=>randomUUID()
const copy=x=>JSON.parse(JSON.stringify(x))
const waitUntil=async (fn,label,ms=5000)=>{
  const stop=performance.now()+ms
  do {const item=await fn();if(item) return item; await delay(18)}while(performance.now()<stop)
  throw new Error('timeout '+label)
}
const agent = (id,owner,member,links=[])=>{
  const config={name:id,icon:0,description:id,prompt:'FIXTURE_ROLE_'+id,model:'local',skills:[],services:[],starter:'',links}
  return {id,owner,draft:config,rev:1,live:1,updated:Date.now(),created:Date.now(),releases:[{v:1,at:Date.now(),by:'fixture',note:'synthetic',config,audience:id==='A'?'team':'selected',members:id==='B'?[member]:[]}]}
}
// Only a server-side, single-use allowance can enter this path, not a request flag.
// Reuse the real Jobs.start→take→execute and Runtime.run; no second independent user slot.
// Other jobs continue through the unmodified worker. Method take() is internal, not a public API.
function nestedJobs(real,ctx,valid,metrics){
  const nested=Object.create(real)
  const reserved=Object.create(real.runtime)
  nested.runtime=reserved
  nested.start=(user,q,messageId,login,grant)=>{
    valid();ctx.recheck()
    allow(!ctx.exec.staff && !ctx.exec.draftTrial && !ctx.exec.approval && !ctx.team.approveTasks,'PoC scoped to ordinary live users, no delegated approval')
    allow(user===ctx.user && q.team===ctx.team.id && q.agent===ctx.link.id && q.v===ctx.link.v)
    const ticket=real.start(user,q,messageId,login,grant)
    const j=real.read(user,q.team,ticket.id)
    if(j.status!=='queued') return ticket
    allow(!j.needsApproval && j.v===ctx.link.v && j.caller===grant.caller && j.via==='a2a')
    const parent=real.read(user,q.team,ctx.exec.job)
    allow(parent.status==='running' && parent.agent===ctx.a.id && parent.runId===ctx.run.id)
    const match=(u,r)=>u===user && r.id===j.agent && r.team===j.team && r.rev===j.v && r.mode==='live' && !r.operation
    let admission=0
    reserved.canStart=(u,r)=>{
      valid();ctx.recheck()
      allow(match(u,r) && !admission && ctx.runtime.busy(u,r.team) && !ctx.path.includes(j.agent) && ctx.slots?.size===2 && ctx.slots.busy===1)
      admission=1;metrics.admissions++
      return true
    }
    reserved.run=(u,r,signal,send,guard,execution)=>{
      valid();ctx.recheck();allow(match(u,r) && admission===1 && execution.job===j.id)
      admission=2
      return ctx.runtime.run(u,r,signal,(e)=>{
        if(e.type==='start')ctx.send({type:'delegate',name:ctx.name,id:e.id})
        send(e)
      },()=>{ctx.recheck();guard?.()},{
        ...execution, parent:ctx.run.id, trace:ctx.run.trace, slots:ctx.slots, path:[...ctx.path,ctx.a.id],
      })
    }
    const started=nested.take(j)
    ctx.childFinished=started
    check(started && admission===2,'The test worker is full; no child lease issued')
    return ticket
  }
  return nested
}

// Capture identities only for the two leases created in this test's own directory.
const scopedIds=nonce=>docker('ps','-aq','--no-trunc','--filter','label=mira-lease='+nonce)
const guest=(id,code,...args)=>docker('exec','--user','65532:65532',id,'python','-IBc',code,...args)
function provenance(runs, leases) {
  assert.equal(runs.length,2,'need exactly two records active simultaneously')
  let nonces = readdirSync(leases).filter(f=>/^[a-f0-9]{24}\.lease$/.test(f)).map(f=>f.slice(0,-6))
  assert.equal(nonces.length,2,'exactly two local lease receipts')
  const pair=runs.sort((a,b)=>a.agentId.localeCompare(b.agentId)).map(r=>{
    const a=r.isolation
    assert.equal(r.status,'running')
    assert.equal(a.provider,'opensandbox');assert.equal(a.policyChecked,true);assert.equal(a.state,'active')
    const nonce=nonces.find(n=>digest(n).slice(0,24)===a.receipt)
    assert(nonce)
    const id=scopedIds(nonce)
    assert.match(id,/^[0-9a-f]{64}$/)
    assert.equal(digest(id).slice(0,16),a.worker)
    const c=JSON.parse(docker('inspect','--type=container',id))[0]
    assert.equal(c.Id,id)
    assert.equal(c.Image,pinned.image)
    assert.equal(c.Config.Labels['mira-lease'],nonce)
    assert.equal(c.Config.Labels['io.mira.worker'],'dsh-0.2.3a3-execd-1.1.0')
    assert(c.State.Running && c.State.Pid>0)
    assert.equal(c.Config.User,'65532:65532')
    const h=c.HostConfig
    assert(h.ReadonlyRootfs && h.AutoRemove && !h.Privileged && !h.Binds?.length)
    assert.equal(h.NetworkMode,'none')
    assert.equal(h.Memory,512*1024**2)
    assert.equal(h.NanoCpus,1e9)
    assert.equal(h.PidsLimit,64)
    assert(c.NetworkSettings.SandboxID)
    return {id,nonce,agent:r.agentId,run:r.id,worker:a.worker,pid:c.State.Pid,networkNamespace:c.NetworkSettings.SandboxID}
  })
  assert.deepEqual(pair.map(p=>p.agent),['A','B'])
  for(const k of ['id','nonce','run','worker','pid','networkNamespace']) assert.notEqual(pair[0][k],pair[1][k],k)
  return pair
}
function proveIsolation(pair) {
  const name='mira-proof-'+uid()
  const codes=[
    'import sys;from pathlib import Path;p=[Path(x)/sys.argv[1] for x in ("/dev/shm/mira","/tmp")];assert all(not f.exists() for f in p);[f.write_text(sys.argv[2]) for f in p];print("created")',
    'import sys;from pathlib import Path;p=[Path(x)/sys.argv[1] for x in ("/dev/shm/mira","/tmp")];assert all(f.read_text()==sys.argv[2] for f in p);print("isolated")'
  ]
  const marks=[uid(),uid()]
  assert.notEqual(marks[0],marks[1])
  for(let i=0;i<2;i++)assert.equal(guest(pair[i].id,codes[0],name,marks[i]),'created')
  for(let i=0;i<2;i++)assert.equal(guest(pair[i].id,codes[1],name,marks[i]),'isolated')
  return {sameFilename:name,paths:['/dev/shm/mira','/tmp'],differentContentsReadBack:true,markersSha256:marks.map(digest)}
}
const scenarioList=['return','cancel','timeout','revoke']
async function runReal(mode,scenario) {
  const timeoutMs=scenario==='timeout'?45000:120000
  process.env.MIRA_RUN_TIMEOUT_MS=String(timeoutMs)
  const dataDir=mkdtempSync(join(tmpdir(),'mira-dual-pilot-'))
  const leases=join(dataDir,'execution','leases')
  const pool=makeRunner(dataDir,'opensandbox')
  assert(pool && pool.info().mode==='opensandbox' && pool.info().limit===2)
  const db=new Store(':memory:',()=>[{id:'local',provider:'local',name:'synthetic-no-network',context:8192,ready:true}])
  const owner=db.onboard(),reader=db.onboard(),team=db.profile(owner.user).teams[0].id
  const code=db.execute(owner.user,{op:'invite',team,role:'member'})
  db.execute(reader.user,{op:'team.join',team,code})
  const change=f=>{const {team:t}=db.space(owner.user,team);f(t);db.write(t)}
  change(t=>{
    t.agents=[agent('A',owner.user,reader.user,[{id:'B',v:1,brief:'复核'}]),agent('B',owner.user,reader.user)]
    assert(!t.quotas?.some(q=>q.scope==='member' && q.id===reader.user))
  })
  const all=table=>db.db.prepare('SELECT body FROM '+table+' ORDER BY rowid').all().map(r=>JSON.parse(r.body))
  const rows=()=>all('runs')
  const jobs=()=>all('jobs')
  const proof={mode,scenario,admissions:0,timeoutMs,memberLimit:1,boxLimit:2,events:[],model:[]}
  const ticket='ticket-'+uid().slice(0,8)
  const receipt='B-receipt:'+ticket
  const joined='A-confirmed:'+receipt
  let pair, ready=false, probeFailure, first, server, completed=false
  const env={}
  experiments.set(db,env)
  const generate=async g=>{
    try{
      const b=g.system.includes('FIXTURE_ROLE_B')
      assert(g.text.includes(ticket))
      proof.model.push(b?'B':'A')
      if(b){
        assert.equal(pool.info().active,2)
        pair=provenance(rows(),leases)
        proof.pair=pair.map(({nonce,...safe})=>safe)
        proof.files=proveIsolation(pair)
        ready=true
        if(scenario!=='return'){
          try{await delay(135000,undefined,{signal:g.signal})}
          catch(e){ if(g.signal.aborted){proof.gatewayStopped=true;throw e} throw e }
          throw Error('gateway did not stop')
        }
      }else{
        assert.equal(scenario,'return')
        assert(g.system.includes(receipt),'A must receive the actual B result')
      }
      const text=b?receipt:joined
      g.emit(text)
      return {text,tokens:4}
    }catch(e){
      if(!g.signal.aborted)probeFailure=e
      throw e
    }
  }
  // The only in-process change is local dispatch using the original rpc/jobs & a trusted child lease.
  // Keep the parent's reservation until the child's asynchronous shutdown has drained.
  env.invoke=async ctx=>{
    const {user,a,link,runtime,exec,run,signal}=ctx
    assert.equal(user,reader.user);assert.equal(link.id,'B');assert.equal(a.id,'A')
    assert.equal(exec.job,run.job);assert.equal(runtime,env.runtime)
    const source=env.jobs.read(user,team,exec.job)
    const valid=()=>{
      allow(db.session(reader.token)===user)
      const {team:current,me}=db.space(user,team)
      const b=current.agents.find(v=>v.id===link.id)
      allow(b && b.live===link.v && canUse(b,me),'Grant or version changed')
    }
    const scoped=nestedJobs(env.jobs,ctx,valid,proof)
    const observer={caller:'internal:A:'+source.session,valid,send:async()=>{throw Error('Unexpected stream')}}
    const call=async(method,params)=>{
      const {team:fresh,me}=db.space(user,team)
      const request={jsonrpc:'2.0',id:uid(),method,params}
      const p=copy(await rpc(scoped,fresh,me,link.id,copy(request),new AbortController().signal,exec.login,observer))
      assert.equal(p.id,request.id)
      if(p.error) throw new AppError('A2A '+p.error.code)
      return p.result
    }
    let abortListener, cancelPending
    try{
      const input=copy(ctx.payload)
      assert.equal(readRequest(input).immediate,true)
      const out=await call('SendMessage',input)
      assert.equal(SendMessageResponse.fromJSON(out).payload?.$case,'task')
      let task=out.task
      proof.childTask=task.id
      const push=(method,t)=>{
        assert.equal(t.id,proof.childTask)
        const row=method+':'+t.status.state
        if(proof.events.at(-1)!==row)proof.events.push(row)
      }
      push('SendMessage',task)
      abortListener=()=>{
        if(cancelPending) return
        // A Web cancel is inside Store.atomic. Let it COMMIT before taking the child transaction.
        cancelPending=Promise.resolve().then(()=>call('CancelTask',{id:task.id})).then(cancelled=>{
          push('CancelTask',cancelled)
          assert.equal(cancelled.status.state,'TASK_STATE_CANCELED')
        })
        cancelPending.catch(()=>{})
      }
      signal.addEventListener('abort',abortListener,{once:true})
      if(signal.aborted)abortListener()
      while(['TASK_STATE_SUBMITTED','TASK_STATE_WORKING'].includes(task.status.state)){
        if(signal.aborted){
          await cancelPending
          signal.throwIfAborted()
        }
        ctx.recheck()
        await delay(40)
        task=await call('GetTask',{id:task.id})
        push('GetTask',task)
      }
      assert.equal(task.status.state,'TASK_STATE_COMPLETED')
      const decoded=Task.fromJSON(task)
      assert.equal(decoded.status.state,TaskState.TASK_STATE_COMPLETED)
      ctx.recheck()
      return decoded.artifacts[0].parts[0].content.value
    }finally{
      if(abortListener)signal.removeEventListener('abort',abortListener)
      try{ if(cancelPending)await cancelPending }
      finally{ if(ctx.childFinished)await ctx.childFinished }
    }
  }

  try{
    await pool.health()
    server=(mode==='stock'?stockApp:probeApp)(db,{generate,sandbox:pool})
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const base='http://127.0.0.1:'+server.address().port
    const post=async q=>{
      const res=await fetch(base+'/api/jobs',{method:'POST',redirect:'error',
        headers:{Origin:base,Cookie:'mira_session='+reader.token,'X-Mira-User':reader.user,'Content-Type':'application/json'},
        body:JSON.stringify({team,...q}),signal:AbortSignal.timeout(15000)})
      const packet=await res.json()
      assert.equal(res.status,200,packet.message)
      return packet
    }
    first=await post({op:'send',agent:'A',v:1,text:ticket})
    const parent=()=>jobs().find(j=>j.id===first.id)
    const isEnd=j=>j && ['error','cancelled','done'].includes(j.status)
    await waitUntil(()=>{
      if(probeFailure)throw probeFailure
      if(!ready && isEnd(parent()))throw Error('No simultaneous live A/B proof: '+(parent().error||'premature exit'))
      return ready
    },'two live DSH workers',115000)
    if(scenario==='cancel') await post({op:'cancel',id:first.id})
    if(scenario==='revoke') change(t=>{t.agents[1].revoked=[reader.user]})
    await waitUntil(()=>jobs().every(isEnd) && rows().every(r=>r.status!=='running') && pool.info().active===0,'final jobs and worker drain',160000)
    if(probeFailure) throw probeFailure
    const terminal=parent()
    const activeRows=rows()
    const a=activeRows.find(r=>r.agentId==='A'),b=activeRows.find(r=>r.agentId==='B')
    assert.equal(activeRows.length,2)
    assert.equal(a.id,terminal.runId)
    assert.equal(a.job,first.id)
    assert.equal(b.parent,a.id);assert.equal(b.trace,a.trace)
    assert.equal(a.user,reader.user);assert.equal(b.user,reader.user)
    if(mode==='stock'){
      assert.equal(jobs().length,1);assert.equal(b.job,first.id)
    }else{
      assert.equal(proof.admissions,1);assert.equal(jobs().length,2)
      assert.equal(b.job,proof.childTask)
      const child=jobs().find(j=>j.id===proof.childTask)
      assert.equal(child.agent,'B');assert.equal(child.via,'a2a');assert.equal(child.owner,reader.user)
      assert.equal(child.runId,b.id)
      if(scenario==='return')assert.equal(child.answer,receipt)
      if(scenario==='cancel' || scenario==='timeout'){
        assert.equal(child.status,'cancelled')
        assert(proof.events.includes('CancelTask:TASK_STATE_CANCELED'))
      }
    }
    if(scenario==='return'){
      assert.equal(terminal.status,'done')
      assert.equal(terminal.answer,joined)
      assert.deepEqual(proof.model,['B','A'])
      assert.equal((await post({op:'list',session:first.session})).items.find(j=>j.id===first.id).answer,joined)
      assert(activeRows.every(x=>x.status==='done' && x.isolation.harnessCompleted===true))
      proof.returned=joined
    }else{
      assert.deepEqual(proof.model,['B'])
      assert.equal(proof.gatewayStopped,true)
      assert(jobs().every(j=>!j.answer && j.status!=='done'))
      assert(activeRows.every(x=>!x.isolation.harnessCompleted && x.status!=='done'))
      assert.equal(terminal.status,scenario==='cancel'?'cancelled':'error')
      if(scenario==='timeout'){
        assert.match(a.error,/运行超时/)
        assert(a.ms>=timeoutMs-250)
      }
      if(scenario==='revoke'){
        const {team:t,me}=db.space(reader.user,team)
        assert.equal(canUse(t.agents.find(a=>a.id==='B'),me),false)
        assert(jobs().every(j=>j.status==='error'))
      }
    }
    assert.equal(pool.info().active,0)
    assert.equal(pool.info().cleanup,0)
    assert(pool.available(2),'two physical slots did not return')
    assert.equal(db.pendingCleanup().length,0)
    assert.equal(readdirSync(leases).filter(f=>f.endsWith('.lease')).length,0)
    assert(activeRows.every(x=>x.isolation.provider==='opensandbox' && x.isolation.state==='released' && x.isolation.policyChecked))
    for(const {id,nonce} of pair){
      assert.equal(scopedIds(nonce),'','worker remains by lease')
      assert.equal(docker('ps','-aq','--no-trunc','--filter','id='+id),'','worker remains by container ID')
    }
    proof.rows=activeRows.map(({id,job,parent,agentId,status,trace,isolation,ms})=>({id,job,parent,agentId,status,trace,isolation,ms}))
    proof.jobs=jobs().map(({id,agent,via,status})=>({id,agent,via,status}))
    proof.cleanup={active:0,pending:0,leaseFiles:0,workersById:0,workersByLabel:0,bothSlotsAvailable:true}
    completed=true
  }finally{
    try{
      if(server){
        await server.closeWorker()
        await new Promise(resolve=>server.close(resolve))
      }
    }finally{
      await pool.shutdown()
      const residual=readdirSync(leases).filter(f=>f.endsWith('.lease'))
      db.db.close()
      if(!residual.length && !pool.info().active) rmSync(dataDir,{recursive:true,force:true})
      else console.error('WARNING: keep this test directory for local cleanup review:',dataDir)
      if(!completed)console.error(JSON.stringify({state:'NOT_PASSED',mode,scenario,model:proof.model,events:proof.events,leaseFiles:residual.length,active:pool.info().active}))
    }
  }
  return proof
}
const selection=process.argv.find(v=>v.startsWith('--only='))?.slice(7)
const scenarios=selection?[selection]:scenarioList
assert(scenarios.every(s=>scenarioList.includes(s)),'Use --only=return|cancel|timeout|revoke or omit to run all')
const modes=modeArg?[modeArg]:['stock','local-lease']
for(const mode of modes)for(const scenario of scenarios){
  const verified=await runReal(mode,scenario)
  reports.push(verified)
  console.error('MIRA_EVIDENCE '+JSON.stringify({
    state:'SCENARIO_PASSED',mode,scenario,memberLimit:verified.memberLimit,model:verified.model,
    jobs:verified.jobs.map(({agent,via,status})=>({agent,via,status})),events:verified.events,
    identities:verified.pair.map(({agent,id,pid,networkNamespace,worker})=>({agent,docker:id.slice(0,12),pid,network:networkNamespace.slice(0,12),worker})),
    separateFiles:verified.files.differentContentsReadBack,paths:verified.files.paths,
    runs:verified.rows.map(r=>({agent:r.agentId,status:r.status,policy:r.isolation.policyChecked,dsh:!!r.isolation.harnessCompleted,release:r.isolation.state,ms:r.ms})),
    parentLinked:true,returned:verified.returned,gatewayStopped:verified.gatewayStopped,cleanup:verified.cleanup
  }))
}
console.log(JSON.stringify({state:(selection||modeArg)?'SELECTED_SCENARIOS_PASSED':'EIGHT_SCENARIOS_PASSED',commit,at:new Date().toISOString(),
  environment,node:process.version,sdk:sdkVersion,protocol:A2A_PROTOCOL_VERSION,worker:pinned,model:'deterministic callback, no LLM',reports},null,2))
