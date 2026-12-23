const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("ADR V2 procedural regression", function () {
  let owner, buyer, seller, outsider, oracle, a, b, c, d, e, f;
  let sla, vault, registry, resolution;
  const salt = ethers.encodeBytes32String("characterization");

  async function registerArbs(signers) {
    for (const s of signers) await registry.connect(s).registerArbitrator({value: ethers.parseEther("1")});
  }
  async function registerExperts(signers) {
    for (const s of signers) await registry.connect(s).registerExpert({value: ethers.parseEther("2")});
  }
  async function createSla(disputeType=2) {
    await sla.createSLA(buyer.address, seller.address, ethers.parseEther("1"),
      [{disputeType,operator:0,threshold:100,penaltyBps:1000}]);
  }
  async function opened(disputeType=2) {
    await createSla(disputeType);
    await resolution.connect(buyer).createDispute(1,0,"");
    return 1;
  }
  async function finishWithoutVotes(disputeId=1) {
    await time.increase(86402);
    await resolution.transitionToReveal(disputeId);
    await time.increase(86402);
    await resolution.finalizeVote(disputeId);
  }
  async function finishWithBuyerWinner(disputeId=1) {
    const jury=await resolution.getTier2Jury(disputeId);
    const voters=[a,b,c,d,e,f];
    const byAddress=x=>voters.find(s=>s.address.toLowerCase()===x.toLowerCase());
    const hash=ethers.solidityPackedKeccak256(["uint8","bytes32"],[1,salt]);
    for(const addr of jury) await resolution.connect(byAddress(addr)).commitVote(disputeId,hash);
    await time.increase(86402);
    await resolution.transitionToReveal(disputeId);
    for(const addr of jury) await resolution.connect(byAddress(addr)).revealVote(disputeId,1,salt);
    await time.increase(86402);
    await resolution.finalizeVote(disputeId);
  }

  beforeEach(async function () {
    [owner,buyer,seller,outsider,oracle,a,b,c,d,e,f] = await ethers.getSigners();
    sla = await (await ethers.getContractFactory("SLAContract")).deploy();
    vault = await (await ethers.getContractFactory("EvidenceVault")).deploy();
    registry = await (await ethers.getContractFactory("DisputeRegistryV2")).deploy();
    resolution = await (await ethers.getContractFactory("DisputeResolutionV2")).deploy(
      await sla.getAddress(),await vault.getAddress(),await registry.getAddress());
    await registry.grantRole(await registry.RESOLUTION_ROLE(),await resolution.getAddress());
    await registry.grantRole(await registry.RESOLUTION_ROLE(),owner.address);
    await sla.grantRole(await sla.ORACLE_ROLE(),oracle.address);
  });

  it("I1 refers an empty round without enforcing",async()=>{
    await registerArbs([a,b,c]); await opened();
    await resolution.connect(buyer).escalateToTier2(1);
    await finishWithoutVotes();
    expect((await resolution.disputes(1)).state).to.equal(11n);
    await expect(resolution.enforce(1)).to.be.reverted;
  });
  it("I2 filters withdrawn and underfunded seats, including after re-entry",async()=>{
    await registerArbs([a,b,c,d]);
    await registry.connect(a).unstake();
    expect(await registry.selectJury(0,3)).not.to.include(a.address);
    await registry.connect(a).registerArbitrator({value:ethers.parseEther("1")});
    expect(new Set(await registry.selectJury(2,4)).size).to.equal(4);
    await registry.slash(a.address,ethers.parseEther("0.1"));
    expect(await registry.selectJury(0,3)).not.to.include(a.address);
    await expect(registry.selectJury(0,4)).to.be.reverted;
    await expect(registry.connect(a).registerExpert({value:ethers.parseEther("2")})).to.be.reverted;
  });
  it("I3 checks standing and clause membership",async()=>{
    await opened();
    await expect(resolution.connect(outsider).createDispute(1,0,"")).to.be.revertedWith("Party only");
    await expect(resolution.connect(buyer).createDispute(1,1,"")).to.be.revertedWith("Invalid reference");
    await expect(resolution.connect(outsider).escalateToTier2(1)).to.be.revertedWith("Party only");
  });
  for(const version of ["","V2"]) it("C08 substantive ruling "+(version||"V1"),async()=>{
    if(!version){
      registry=await ethers.deployContract("DisputeRegistry");
      resolution=await ethers.deployContract("DisputeResolution",[sla.target,vault.target,registry.target]);
      await registry.grantRole(await registry.RESOLUTION_ROLE(),resolution.target);
    }
    await registerArbs([a,b,c]); await registerExperts([d,e,f,owner,oracle]);
    await opened(); await resolution.connect(buyer).escalateToTier2(1);
    await finishWithBuyerWinner();
    expect((await resolution.disputes(1)).finalRuling).to.equal(1n);
    const appeal=w=>resolution.connect(w).appealToTier3(1,{value:ethers.parseEther("0.5")});
    if(!version){
      await appeal(outsider);
      expect((await resolution.disputes(1)).appellant).to.equal(outsider.address);
      return;
    }
    await expect(resolution.enforce(1)).to.be.revertedWith("Review open");
    for(const w of [outsider,buyer]) await expect(appeal(w)).to.be.revertedWith("Loser only");
    await appeal(seller); await finishWithoutVotes();
    await expect(resolution.connect(seller).claimRefund()).to.changeEtherBalance(seller,ethers.parseEther("0.5"));
    await expect(resolution.connect(seller).claimRefund()).to.be.revertedWith("No refund");
  });
  it("I4 and I5 freeze the opening value and protect Tier 1 review",async()=>{
    await createSla(0);
    await sla.connect(oracle).updateMeasuredValue(1,0,110);
    await resolution.connect(buyer).createDispute(1,0,"");
    await sla.connect(oracle).updateMeasuredValue(1,0,90);
    await resolution.resolveTier1(1);
    expect((await resolution.disputes(1)).finalRuling).to.equal(1n);
    await expect(resolution.enforce(1)).to.be.revertedWith("Review open");
    await registerArbs([a,b,c]); await resolution.connect(seller).escalateToTier2(1);
  });
  it("pauses the reveal clock and rejects empty ballots",async()=>{
    await registerArbs([a,b,c]);await opened();await resolution.connect(buyer).escalateToTier2(1);
    for(const [v,n] of [[a,1],[b,0]])await resolution.connect(v).commitVote(1,ethers.solidityPackedKeccak256(["uint8","bytes32"],[n,salt]));
    await time.increase(86402);await resolution.transitionToReveal(1);
    await resolution.pause();await time.increase(172810);await resolution.unpause();
    await resolution.connect(a).revealVote(1,1,salt);
    await expect(resolution.connect(b).revealVote(1,0,salt)).to.be.revertedWith("Binary only");
    await time.increase(86402);await resolution.finalizeVote(1);
    expect((await resolution.disputes(1)).state).to.equal(11n);
    expect((await registry.arbitrators(a.address)).stakedAmount).to.equal(ethers.parseEther("1"));
  });
});
