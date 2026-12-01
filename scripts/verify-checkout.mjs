// CLI archive journeys own a disposable checkout; never reset the working install.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
let passed=false
const root=process.cwd(),target=await mkdtemp(join(tmpdir(),'nectar-recovery-'))
const args=process.argv.slice(2)
const archive=args[0]==='--archive' ? args[1] : undefined
try {
 // Installation and nested archive journeys need Git history and an index.
 // Copy the working tree below so a local run also exercises uncommitted edits.
 execFileSync('git',['clone','--quiet','--shared','--no-checkout','--',root,target])
 execFileSync('git',['read-tree','HEAD'],{cwd:target})
 const files=execFileSync('git',['ls-files','-z','--cached','--others','--exclude-standard'],{encoding:'utf8'}).split('\0').filter(Boolean)
 for(const file of new Set(files)) {
   // Deleted tracked files are absent during an uncommitted local test.
   await mkdir(dirname(join(target,file)),{recursive:true})
   await cp(join(root,file),join(target,file)).catch(error=>{if(error.code!=='ENOENT')throw error})
 }
 await cp(join(root,'dist'),join(target,'dist'),{recursive:true})
 // The disposable checkout owns its own setup lock. The outer rer verify
 // operation token belongs only to the source checkout and cannot be reused.
 const env={...process.env,NECTAR_TEST_CHECKOUT:'1'}
 delete env.RER_LOCAL_OPERATION
 // RER can refresh dependencies in this checkout during setup or dev.
 // Install private links so that refresh cannot mutate the source checkout.
 execFileSync('pnpm',['install','--frozen-lockfile','--prefer-offline'],{
   cwd:target,stdio:'inherit',env:{...env,CI:'true'}
 })
 const journey=args.includes('--invoice-delivery') ? ['tests/nectar/invoice-delivery-archive.mjs'] :
   ['tests/nectar/recovery.mjs',...args.filter(arg=>arg!=='--smoke'),...((args.includes('--smoke')||process.env.NECTAR_RECOVERY_FULL==='0')?['--smoke']:[])]
 const [program,...parameters]=archive ? ['/bin/bash','-euo','pipefail','-c',archive] : [process.execPath,...journey]
 const child=spawn(program,parameters,{cwd:target,stdio:'inherit',env})
 const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve)})
 assert.equal(code,0,'Public CLI recovery journey passes')
 passed=true
} finally {
 if(passed||!process.env.NECTAR_KEEP_FAILED_WORK)await rm(target,{recursive:true,force:true})
 else console.log('Recovery fixture retained at '+target)
}
