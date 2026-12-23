// Run after hardhat compile. Each case uses the same fixed draws in both arms.
const { ethers: E, network, config, artifacts } = require("hardhat");
const fs = require("fs"), assert = require("node:assert/strict");
const eth = E.parseEther;
const dir = "paired-output";
fs.mkdirSync(dir,{recursive:true});
function cases(seed) {
  let a = seed;
  function u() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ a >>> 15, a | 1);
    t = (t + Math.imul(t ^ t >>> 7, 61 | t)) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  }
  return Array.from({length:400},(_,idx)=>{
    const x=u(), type=[.3,.5,.7,.85,1].findIndex(q=>x<q);
    return {id:idx+1,type,label:u()<.5?1:2,appeal:u()<.4,
      ballots:Array.from({length:8},()=>[u(),u()])};
  });
}
async function run(seed,table,v2,fault) {
  await network.provider.send("hardhat_reset");
  const [admin,buyer,seller,oracle,...pool]=await E.getSigners();
  const wallet=new Map(pool.map(x=>[x.address,x]));
  const suffix=v2?"V2":"";
  const sla=await E.deployContract("SLAContract"), vault=await E.deployContract("EvidenceVault");
  const reg=await E.deployContract("DisputeRegistry"+suffix);
  const res=await E.deployContract("DisputeResolution"+suffix,[sla.target,vault.target,reg.target]);
  await sla.grantRole(await sla.ORACLE_ROLE(),oracle.address);
  await reg.grantRole(await reg.RESOLUTION_ROLE(),res.target);
  const balances=new Map();
  for (const [idx,w] of pool.entries()){
    const value=eth(idx<10?"1":"2");
    balances.set(w.address,value);
    if(idx<10) await reg.connect(w).registerArbitrator({value});
    else await reg.connect(w).registerExpert({value});
  }
  const setup=await (await sla.createSLA(buyer.address,seller.address,eth("1"),
    [100,1000,0,0,200].map((x,i)=>[i,i===1?1:0,x,1000]))).wait();
  const rows=[], receipts=[];
  async function advance(){await network.provider.send("evm_increaseTime",[86402]);}
  for(const {id,type,label,appeal,ballots} of table){
    const row={id,type,gas:0,oracle:0,maintenance:0,zero:0,under:0,miss:0,expertMiss:0,refund:0};
    async function tx(name,promise){
      const receipt=await (await promise).wait();
      assert.equal(receipt.status,1);
      const gas=Number(receipt.gasUsed);
      receipts.push([id,name,receipt.hash,gas]);row.gas+=gas;return gas;
    }
    const objective=type!==2&&type!==3;
    if(objective) row.oracle=await tx("oracle",sla.connect(oracle).updateMeasuredValue(1,type,
      (label===1?[110,900,0,0,190]:[90,1100,0,0,210])[type]));
    await tx("open",res.connect(buyer).createDispute(1,type,""));
    await tx("evidence",vault.connect(buyer).submitEvidence(id,"QmHash",E.id("QmHash")));
    async function vote(expert){
      const members=expert?await res.getTier3Panel(id):await res.getTier2Jury(id);
      const floor=eth(expert?"2":"1");
      const votes=members.map((addr,i)=>{
        const [v,m]=ballots[i+(expert?3:0)];
        if(balances.get(addr)<floor) row.under++;
        if(!balances.get(addr)) row.zero++;
        return {w:wallet.get(addr),vote:v<(expert?.9:.8)?label:3-label,skip:fault&&m<.2,
          salt:E.id([seed,id,expert,i].join("/"))};
      });
      if(v2) assert.equal(row.under,0);
      for(const {w,vote,salt} of votes) await tx("commit",res.connect(w).commitVote(id,E.solidityPackedKeccak256(["uint8","bytes32"],[vote,salt])));
      await advance();await tx("transition",res.transitionToReveal(id));
      for(const {w,vote,salt,skip} of votes) if(!skip) await tx("reveal",res.connect(w).revealVote(id,vote,salt));
      await advance();await tx("finalize",res.finalizeVote(id));
      for(const {w,skip} of votes) if(skip){
        if(expert) row.expertMiss++; else row.miss++;
        const member=expert?await reg.experts(w.address):await reg.arbitrators(w.address);
        const left=balances.get(w.address)-eth("0.1");
        assert.equal(member.stakedAmount,left<0n?0n:left);
        balances.set(w.address,member.stakedAmount);
        if(v2){
          row.maintenance+=await tx("restore",reg.connect(w).topUp({value:floor-member.stakedAmount}));
          balances.set(w.address,floor);
        }
      }
      return Number((await res.disputes(id)).finalRuling);
    }
    if(objective) await tx("objective",res.resolveTier1(id));
    else {
      await tx("escalate",res.connect(buyer).escalateToTier2(id));
      const jury=await vote(false);
      if(jury&&appeal){
        const loser=jury===1?seller:buyer;
        await tx("appeal",res.connect(loser).appealToTier3(id,{value:eth("0.5")}));
        await vote(true);
        if(v2) row.refund=await tx("refund",res.connect(loser).claimRefund());
      }
    }
    const d=await res.disputes(id);
    row.ruling=Number(d.finalRuling);
    if(objective)assert.equal(row.ruling,label);
    row.pending=Number(d.state===11n);
    if(!row.pending){
      if(v2&&d.state!==8n)await advance();
      await tx("close",res.enforce(id));
      assert.equal((await res.disputes(id)).state,9n);
    }
    row.empty=Number(!row.pending&&!row.ruling);
    if(v2)assert.equal(row.empty,0);
    rows.push(row);
  }
  const sum=k=>rows.reduce((s,r)=>s+r[k],0);
  assert.equal(sum("gas"),receipts.reduce((s,r)=>s+r[3],0));
  const result={seed,v2,fault,n:rows.length,objective:rows.filter(r=>r.oracle).length,setup:Number(setup.gasUsed)};
  for(const k of ["gas","oracle","maintenance","refund","pending","empty","under","zero","miss","expertMiss"]) result[k]=sum(k);
  fs.writeFileSync(dir+"/"+[seed,v2,fault].join("-")+".json",JSON.stringify({result,rows,receipts}));
  console.log("PAIR",JSON.stringify(result)); return result;
}
async function main(){
  const info=await artifacts.getBuildInfo("contracts/DisputeResolutionV2.sol:DisputeResolutionV2");
  console.log("ENV",info.solcLongVersion,info.input.settings.evmVersion,network.config.hardfork);
  const runs=[];
  for(let seed=1;seed<=5;seed++){
    const table=cases(seed);
    fs.writeFileSync(dir+"/inputs-"+seed+".json",JSON.stringify(table));
    for(const fault of [false,true]) for(const v2 of [false,true]) runs.push(await run(seed,table,v2,fault));
  }
  fs.writeFileSync(dir+"/summary.json",JSON.stringify(runs,null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1});
