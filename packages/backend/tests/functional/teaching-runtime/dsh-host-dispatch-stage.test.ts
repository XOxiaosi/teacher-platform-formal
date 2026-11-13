import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('DSH input failure tracks actual main-provider dispatch', () => {
  it.each(['after-tool', 'before-main'])('preserves dispatch stage, source and real call charges when recovery fails %s', async scenario => {
    const runtimeRoot = resolve(process.cwd(), '..', '..', '..', 'teacher-platform-dsh-runtime');
    const sessionRoot = await mkdtemp(join(tmpdir(), 'teacher-dsh-dispatch-stage-'));
    const hostPath = fileURLToPath(new URL('../../../../../scripts/dsh-teaching-host.ts', import.meta.url));
    const script = `
      import { join } from 'node:path';
      import { readdir, readFile } from 'node:fs/promises';
      import { pathToFileURL } from 'node:url';
      let input=''; for await(const chunk of process.stdin) input+=chunk;
      const {runtimeRoot,sessionRoot,hostPath,scenario}=JSON.parse(input);
      const {runDshHost,createHostToolBridge}=await import(pathToFileURL(hostPath).href);
      const request={sessionId:'dispatch-stage',executionId:'dispatch-stage-turn',sessionRoot,resume:false,
        message:'查询学生名单'+(scenario==='before-main'?'甲'.repeat(20):''),history:[],model:'synthetic-only',
        budget:{model:'synthetic-only',version:1,maxInputTokens:20000,maxOutputTokens:1000},
        tools:[{name:'students.list',description:'查询合成学生',sideEffect:'read',parameters:{type:'object',properties:{},additionalProperties:false}}]};
      const observed=[], frames=[], cache=new Map(); let mainCalls=0;
      const load=async path=>{
        if(path==='packages/llm/llm-deepseek/src/index.ts'){
          const llm=await load('packages/llm/llm/src/index.ts');
          return {name:'offline-stage-provider',inject:['llm'],apply(ctx){
            class Offline extends llm.LlmAdapter {async *stream(options){
              observed.push(options.purpose??'main');
              if(options.purpose==='compaction'){
                yield {type:'block-start',index:0,blockType:'text'};
                yield {type:'text-delta',index:0,text:'第一人甲'};
                yield {type:'block-end',index:0,block:{type:'text',text:'第一人甲'}};
                yield {type:'usage',usage:{inputTokens:50,outputTokens:1000,cacheReadTokens:0,cacheWriteTokens:0,totalTokens:1050}};
                yield {type:'finish',reason:{kind:'max-tokens'}};return;
              }
              mainCalls++;
              if ((scenario==='before-main' && mainCalls===1) || (scenario==='after-tool' && mainCalls===2)) {
                yield {type:'finish',reason:{kind:'error',failure:{code:'CONTEXT_WINDOW_EXCEEDED',message:'synthetic provider context limit'}}}; return;
              }
              const block={type:'tool-call',id:'lookup',name:'students_list',arguments:'{}'};
              yield {type:'block-start',index:0,blockType:'tool-call'};
              yield {type:'tool-call-delta',index:0,id:'lookup',name:'students_list',argumentsDelta:'{}'};
              yield {type:'block-end',index:0,block};
              yield {type:'usage',usage:{inputTokens:80,outputTokens:20,cacheReadTokens:0,cacheWriteTokens:0,totalTokens:100}};
              yield {type:'finish',reason:{kind:'tool-calls'}};
            }}
            ctx.llm.registerAdapter(['deepseek-official'],new Offline());
          }};
        }
        if(!cache.has(path))cache.set(path,import(pathToFileURL(join(runtimeRoot,path)).href));
        return cache.get(path);
      };
      let bridge;
      bridge=createHostToolBridge(request,frame=>{
        frames.push(frame);
        queueMicrotask(()=>bridge.receive(frame.type==='tool_call'
          ? {type:'tool_result',sessionId:frame.sessionId,executionId:frame.executionId,callId:frame.callId,result:{ok:true,value:{students:'合成学生详细资料'}}}
          : {type:'budget_result',sessionId:frame.sessionId,executionId:frame.executionId,callId:frame.callId,phase:frame.type==='budget_reserve'?'reserve':'settle',ok:true}));
      });
      let outcome;
      try{outcome=await runDshHost(runtimeRoot,request,bridge,load);}catch(error){outcome={code:error.code,mainRequestAttempted:error.mainRequestAttempted};}
      finally{bridge.close();}
      const walk=async dir=>(await Promise.all((await readdir(dir,{withFileTypes:true})).map(e=>e.isDirectory()?walk(join(dir,e.name)):[join(dir,e.name)]))).flat();
      const log=(await walk(sessionRoot)).find(path=>path.endsWith('.jsonl'));
      const events=(await readFile(log,'utf8')).trim().split(/\\r?\\n/).slice(1).map(JSON.parse);
      const raw=events.find(e=>e.type==='user/message'&&e.data?.teachingExecutionId===request.executionId);
      const rawText=(raw?.data?.content??raw?.data?.message?.content??[]).filter(b=>b.type==='text').map(b=>b.text).join('');
      process.stdout.write(JSON.stringify({outcome,observed,frames,rawPreserved:rawText===request.message,replacements:events.filter(e=>e.surfaceOp?.op==='replace').length}));
    `;
    try {
      const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
        cwd: runtimeRoot, input: JSON.stringify({ runtimeRoot, sessionRoot, hostPath, scenario }), encoding: 'utf8', timeout: 30_000,
        maxBuffer: 2 * 1024 * 1024,
      });
      expect(child.status, child.stderr || child.error?.message).toBe(0);
      const output = JSON.parse(child.stdout);
      const mainCalls = scenario === 'after-tool' ? 2 : 1;
      const toolCalls = scenario === 'after-tool' ? 1 : 0;
      expect(output.outcome).toEqual({ code: 'DSH_BUDGET_INPUT_TOO_LARGE', mainRequestAttempted: true });
      expect(output.observed.filter((purpose: string) => purpose !== 'compaction')).toHaveLength(mainCalls);
      expect(output.frames.filter((frame: any) => frame.type === 'tool_call')).toHaveLength(toolCalls);
      const settlements = output.frames.filter((frame: any) => frame.type === 'budget_settle');
      expect(settlements).toHaveLength(output.observed.length);
      expect(output.frames.filter((frame: any) => frame.type === 'budget_reserve')).toHaveLength(output.observed.length);
      if (toolCalls) expect(settlements[0]).toMatchObject({ usage: { promptTokens: 80, completionTokens: 20 } });
      expect(settlements.some((frame: any) => frame.usage === null)).toBe(true);
      expect(settlements.some((frame: any) => frame.usage?.promptTokens === 50 && frame.usage?.completionTokens === 1000)).toBe(true);
      expect(output.rawPreserved).toBe(true);
      expect(output.replacements).toBe(0);
    } finally { await rm(sessionRoot, { recursive: true, force: true }); }
  }, 60_000);
});
