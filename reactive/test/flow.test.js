// The whole loop, on one Hardhat chain standing in for three: lockers on "Base"
// and "Ethereum", VaultOutcomes on "Base", and the VaultReactor on "Reactive".
// The Reactive system contract and the callback proxies are played by the test:
// it hands each log to react() as the system would, and delivers each callback
// the reactor asks for through the proxy, with the reactor's address written
// into the first argument as the proxy does.
const { expect } = require("chai");
const { ethers, network } = require("hardhat");

const SYSTEM = "0x8888888888888888888888888888888888888888";
const BASE = 84532n;
const ETH = 11155111n;
const IGNORE = "0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad";

async function setup() {
  const [deployer, seller, winner, stranger, proxy] = await ethers.getSigners();
  const reporter = ethers.Wallet.createRandom();

  const Mock = await ethers.getContractFactory("MockSystem");
  const mock = await Mock.deploy();
  await network.provider.send("hardhat_setCode", [SYSTEM, await ethers.provider.getCode(await mock.getAddress())]);
  await network.provider.send("hardhat_impersonateAccount", [SYSTEM]);
  await network.provider.send("hardhat_setBalance", [SYSTEM, "0x56BC75E2D63100000"]);
  const system = await ethers.getSigner(SYSTEM);
  const systemIface = Mock.interface;

  const outcomes = await (await ethers.getContractFactory("VaultOutcomes")).deploy(proxy.address, reporter.address);
  const Locker = await ethers.getContractFactory("LotLocker");
  const lockerBase = await Locker.deploy(proxy.address);
  const lockerEth = await Locker.deploy(proxy.address);
  const reactor = await (await ethers.getContractFactory("VaultReactor")).deploy(
    BASE,
    await outcomes.getAddress(),
    [BASE, ETH],
    [await lockerBase.getAddress(), await lockerEth.getAddress()],
  );
  for (const c of [outcomes, lockerBase, lockerEth]) await c.setReactor(await reactor.getAddress());

  const nft = await (await ethers.getContractFactory("MockNFT")).deploy();
  const token = await (await ethers.getContractFactory("MockToken")).deploy();

  /** Hands one log to react(), as the system contract does. */
  async function react(contract, chainId, receipt, eventName) {
    const log = receipt.logs.find((l) => l.address === contract.target && contract.interface.parseLog(l)?.name === eventName);
    if (!log) throw new Error(`no ${eventName}`);
    const t = log.topics.map((x) => BigInt(x));
    const record = {
      chainId,
      contractAddress: log.address,
      topic0: t[0],
      topic1: t[1] ?? 0n,
      topic2: t[2] ?? 0n,
      topic3: t[3] ?? 0n,
      data: log.data,
      blockNumber: BigInt(log.blockNumber),
      opCode: BigInt(t.length),
      blockHash: BigInt(log.blockHash),
      txHash: BigInt(log.transactionHash),
      logIndex: BigInt(log.index),
    };
    return (await reactor.connect(system).react(record)).wait();
  }

  /** The callbacks a react() asked for, as the system contract recorded them. */
  function callbacks(receipt) {
    return receipt.logs
      .filter((l) => l.address.toLowerCase() === SYSTEM.toLowerCase())
      .map((l) => systemIface.parseLog(l))
      .filter((e) => e?.name === "CallbackRequested")
      .map((e) => ({ chainId: e.args.chainId, recipient: e.args.recipient, payload: e.args.payload }));
  }

  /** Delivers a callback through the proxy, with `sender` written into the first argument. */
  async function deliver(cb, sender = reactor.target) {
    const p = ethers.getBytes(cb.payload);
    p.set(ethers.getBytes(ethers.zeroPadValue(sender, 32)), 4);
    return (await proxy.sendTransaction({ to: cb.recipient, data: ethers.hexlify(p) })).wait();
  }

  async function sign(lotKey, claimHash, kind, validUntil, key = reporter) {
    const d = await outcomes.digest(lotKey, claimHash, kind, validUntil);
    return ethers.Signature.from(key.signingKey.sign(d));
  }

  return { deployer, seller, winner, stranger, proxy, reporter, system, outcomes, lockerBase, lockerEth, reactor, nft, token, react, callbacks, deliver, sign };
}

const later = async (s) => BigInt((await ethers.provider.getBlock("latest")).timestamp + s);

describe("Dark Vault onchain lots, through the VaultReactor", () => {
  it("subscribes to the result and to every locker's locks and claims", async () => {
    const { reactor, outcomes, lockerBase, lockerEth } = await setup();
    const sys = await ethers.getContractAt("MockSystem", SYSTEM);
    const subs = (await sys.queryFilter(sys.filters.Subscribed())).map((e) => [e.args.chainId, e.args.target, e.args.topic0]);
    expect(subs).to.deep.include([BASE, outcomes.target, await reactor.OUTCOME_RELAYED()]);
    for (const [c, l] of [[BASE, lockerBase], [ETH, lockerEth]]) {
      expect(subs).to.deep.include([c, l.target, await reactor.LOT_LOCKED()]);
      expect(subs).to.deep.include([c, l.target, await reactor.LOT_CLAIMED()]);
    }
    expect(IGNORE).to.match(/^0x/);
  });

  it("sells an NFT on Ethereum to a winner nobody knows, and tells Base it was delivered", async () => {
    const s = await setup();
    const lotKey = ethers.id("auction-1 lot secret");
    await s.nft.mint(s.seller.address, 7);
    await s.nft.connect(s.seller).approve(s.lockerEth.target, 7);

    // 1. The seller locks it. The reactor tells VaultOutcomes, and the auction can open.
    const locked = await (await s.lockerEth.connect(s.seller).lock(lotKey, s.nft.target, 1, 7)).wait();
    let r = await s.react(s.lockerEth, ETH, locked, "LotLocked");
    let [cb] = s.callbacks(r);
    expect(cb.chainId).to.equal(BASE);
    expect(cb.recipient).to.equal(s.outcomes.target);
    await s.deliver(cb);
    const lot = await s.outcomes.lots(lotKey);
    expect(lot.lockedOn).to.equal(ETH);
    expect(lot.assetHash).to.equal(await s.lockerEth.assetHash(s.nft.target, 1, 7));

    // 2. The auction ends on Zcash. The winner's browser made the claim hash when it bid.
    const to = s.winner.address;
    const salt = ethers.hexlify(ethers.randomBytes(32));
    const claimHash = await s.lockerEth.claimHashOf(lotKey, to, salt);
    const until = await later(3600);
    const sig = await s.sign(lotKey, claimHash, 1, until);
    // Anyone may relay it; here a stranger does.
    const relayed = await (await s.outcomes.connect(s.stranger).relay(lotKey, claimHash, 1, until, sig.v, sig.r, sig.s)).wait();
    r = await s.react(s.outcomes, BASE, relayed, "OutcomeRelayed");
    [cb] = s.callbacks(r);
    expect(cb.chainId).to.equal(ETH);
    expect(cb.recipient).to.equal(s.lockerEth.target);
    await s.deliver(cb);

    // 3. Only the address behind the hash can receive it, whoever sends the claim.
    await expect(s.lockerEth.connect(s.stranger).claim(lotKey, s.stranger.address, salt)).to.be.revertedWithCustomError(s.lockerEth, "WrongClaim");
    const claimed = await (await s.lockerEth.connect(s.stranger).claim(lotKey, to, salt)).wait();
    expect(await s.nft.ownerOf(7)).to.equal(to);

    // 4. The reactor tells VaultOutcomes, and the site pays the seller.
    r = await s.react(s.lockerEth, ETH, claimed, "LotClaimed");
    [cb] = s.callbacks(r);
    await s.deliver(cb);
    expect((await s.outcomes.lots(lotKey)).claimedAt).to.be.greaterThan(0n);
    expect((await s.reactor.lots(lotKey)).stage).to.equal(3n);
  });

  it("sends tokens straight back to the seller when the result says so", async () => {
    const s = await setup();
    const lotKey = ethers.id("unsold");
    await s.token.mint(s.seller.address, 1000n);
    await s.token.connect(s.seller).approve(s.lockerBase.target, 1000n);
    const locked = await (await s.lockerBase.connect(s.seller).lock(lotKey, s.token.target, 2, 1000n)).wait();
    expect(await s.token.balanceOf(s.seller.address)).to.equal(0n);
    await s.deliver(s.callbacks(await s.react(s.lockerBase, BASE, locked, "LotLocked"))[0]);

    const until = await later(600);
    const sig = await s.sign(lotKey, ethers.ZeroHash, 2, until);
    const relayed = await (await s.outcomes.relay(lotKey, ethers.ZeroHash, 2, until, sig.v, sig.r, sig.s)).wait();
    const settled = await s.deliver(s.callbacks(await s.react(s.outcomes, BASE, relayed, "OutcomeRelayed"))[0]);
    expect(await s.token.balanceOf(s.seller.address)).to.equal(1000n);
    await s.deliver(s.callbacks(await s.react(s.lockerBase, BASE, settled, "LotClaimed"))[0]);
    expect((await s.outcomes.lots(lotKey)).kind).to.equal(2n);
    expect((await s.outcomes.lots(lotKey)).claimedAt).to.be.greaterThan(0n);
  });

  it("takes one result per lot, signed by the site, before it runs out", async () => {
    const s = await setup();
    const lotKey = ethers.id("one result");
    const h = ethers.id("claim");
    const until = await later(100);
    const forged = await s.sign(lotKey, h, 1, until, ethers.Wallet.createRandom());
    await expect(s.outcomes.relay(lotKey, h, 1, until, forged.v, forged.r, forged.s)).to.be.revertedWithCustomError(s.outcomes, "BadSignature");
    const good = await s.sign(lotKey, h, 1, until);
    await expect(s.outcomes.relay(lotKey, h, 1, until + 1n, good.v, good.r, good.s)).to.be.revertedWithCustomError(s.outcomes, "BadSignature");
    await s.outcomes.relay(lotKey, h, 1, until, good.v, good.r, good.s);
    const back = await s.sign(lotKey, ethers.ZeroHash, 2, until);
    await expect(s.outcomes.relay(lotKey, ethers.ZeroHash, 2, until, back.v, back.r, back.s)).to.be.revertedWithCustomError(s.outcomes, "AlreadyDecided");

    const late = ethers.id("late");
    const sig = await s.sign(late, h, 1, until);
    await network.provider.send("evm_increaseTime", [200]);
    await expect(s.outcomes.relay(late, h, 1, until, sig.v, sig.r, sig.s)).to.be.revertedWithCustomError(s.outcomes, "Expired");
  });

  it("refuses callbacks from anyone but the reactor, through anything but the proxy", async () => {
    const s = await setup();
    const lotKey = ethers.id("x");
    const fake = { chainId: BASE, recipient: s.outcomes.target, payload: s.outcomes.interface.encodeFunctionData("confirmLocked", [ethers.ZeroAddress, lotKey, ETH, ethers.ZeroHash]) };
    await expect(s.deliver(fake, s.stranger.address)).to.be.revertedWithCustomError(s.outcomes, "NotReactor");
    await expect(s.outcomes.connect(s.stranger).confirmLocked(s.reactor.target, lotKey, ETH, ethers.ZeroHash)).to.be.revertedWithCustomError(s.outcomes, "NotAuthorized");
    await expect(s.outcomes.connect(s.stranger).setReactor(s.stranger.address)).to.be.revertedWithCustomError(s.outcomes, "NotDeployer");
    await expect(s.outcomes.setReactor(s.stranger.address)).to.be.revertedWithCustomError(s.outcomes, "ReactorAlreadySet");
  });

  it("ignores a result for a lot it never saw locked, a second lock under the same key, and a claim before any result", async () => {
    const s = await setup();
    const lotKey = ethers.id("ignored");
    const until = await later(600);
    const sig = await s.sign(lotKey, ethers.id("c"), 1, until);
    const relayed = await (await s.outcomes.relay(lotKey, ethers.id("c"), 1, until, sig.v, sig.r, sig.s)).wait();
    let r = await s.react(s.outcomes, BASE, relayed, "OutcomeRelayed");
    expect(s.callbacks(r)).to.have.length(0);

    const key2 = ethers.id("twice");
    await s.nft.mint(s.seller.address, 1);
    await s.nft.mint(s.seller.address, 2);
    await s.nft.connect(s.seller).approve(s.lockerBase.target, 1);
    await s.nft.connect(s.seller).approve(s.lockerEth.target, 2);
    const a = await (await s.lockerBase.connect(s.seller).lock(key2, s.nft.target, 1, 1)).wait();
    const b = await (await s.lockerEth.connect(s.seller).lock(key2, s.nft.target, 1, 2)).wait();
    expect(s.callbacks(await s.react(s.lockerBase, BASE, a, "LotLocked"))).to.have.length(1);
    expect(s.callbacks(await s.react(s.lockerEth, ETH, b, "LotLocked"))).to.have.length(0);

    // A lock "reported" from an address that isn't a known locker is nobody's lot.
    const other = await (await ethers.getContractFactory("LotLocker")).deploy(s.proxy.address);
    await s.nft.mint(s.seller.address, 3);
    await s.nft.connect(s.seller).approve(other.target, 3);
    const c = await (await other.connect(s.seller).lock(ethers.id("rogue"), s.nft.target, 1, 3)).wait();
    expect(s.callbacks(await s.react(other, BASE, c, "LotLocked"))).to.have.length(0);
  });

  it("lets a seller take a lot back after 30 days with no result, and not before", async () => {
    const s = await setup();
    const lotKey = ethers.id("stuck");
    await s.nft.mint(s.seller.address, 9);
    await s.nft.connect(s.seller).approve(s.lockerBase.target, 9);
    await s.lockerBase.connect(s.seller).lock(lotKey, s.nft.target, 1, 9);
    await expect(s.lockerBase.connect(s.seller).reclaim(lotKey)).to.be.revertedWithCustomError(s.lockerBase, "TooEarly");
    await expect(s.lockerBase.connect(s.stranger).reclaim(lotKey)).to.be.revertedWithCustomError(s.lockerBase, "NotSeller");
    await network.provider.send("evm_increaseTime", [30 * 24 * 3600 + 1]);
    await s.lockerBase.connect(s.seller).reclaim(lotKey);
    expect(await s.nft.ownerOf(9)).to.equal(s.seller.address);
  });

  it("can be paused and resumed by its owner only", async () => {
    const s = await setup();
    await expect(s.reactor.connect(s.stranger).pause()).to.be.revertedWithCustomError(s.reactor, "NotOwner");
    await s.reactor.pause();
    await s.reactor.resume();
  });
});

describe("DemoNFT", () => {
  it("mints to anyone and can be locked and claimed like any ERC-721", async () => {
    const s = await setup();
    const demo = await (await ethers.getContractFactory("DemoNFT")).deploy();
    await demo.connect(s.seller).mint();
    expect(await demo.ownerOf(1)).to.equal(s.seller.address);
    await demo.connect(s.seller).approve(s.lockerBase.target, 1);
    const key = ethers.id("demo");
    const locked = await (await s.lockerBase.connect(s.seller).lock(key, demo.target, 1, 1)).wait();
    await s.deliver(s.callbacks(await s.react(s.lockerBase, BASE, locked, "LotLocked"))[0]);
    const salt = ethers.id("salt");
    const h = await s.lockerBase.claimHashOf(key, s.winner.address, salt);
    const until = await later(600);
    const sig = await s.sign(key, h, 1, until);
    const relayed = await (await s.outcomes.relay(key, h, 1, until, sig.v, sig.r, sig.s)).wait();
    await s.deliver(s.callbacks(await s.react(s.outcomes, BASE, relayed, "OutcomeRelayed"))[0]);
    await s.lockerBase.claim(key, s.winner.address, salt);
    expect(await demo.ownerOf(1)).to.equal(s.winner.address);
    expect(await demo.balanceOf(s.seller.address)).to.equal(0n);
  });
});
