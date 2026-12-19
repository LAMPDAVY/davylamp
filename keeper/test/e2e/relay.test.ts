// End to end on one anvil chain that stands in for both Ethereum and the L2. The keeper reads a settable
// lamp, prices and sends real relay transactions to a MockInbox (which enforces the ticket value the way
// Nitro does), and the test delivers each ticket by calling the mirror from the relay's alias, as the
// rollup would. Needs anvil and `forge build` in contracts/; skipped otherwise.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync, type Subprocess } from "bun";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  getAddress,
  getContractAddress,
  http,
  parseEther,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { defaultPolicy, type Deployment } from "../../src/config";
import { run, type KeeperEnv, type TargetReport } from "../../src/keeper";

const out = join(import.meta.dir, "../../../contracts/out");
const hasAnvil = spawnSync(["which", "anvil"]).exitCode === 0;
const ready = hasAnvil && existsSync(join(out, "MockSignal.sol/MockSignal.json"));
if (!ready && process.env.CI) throw new Error("CI must run the keeper end-to-end test: anvil or contract artifacts missing");

function artifact(name: string, file = `${name}.sol`): { abi: Abi; bytecode: Hex; deployed: Hex } {
  const j = JSON.parse(readFileSync(join(out, `${file}/${name}.json`), "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object, deployed: j.deployedBytecode.object };
}

// anvil's first default account deploys; the keeper is a fresh key the test funds.
const deployer = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const keeper = privateKeyToAccount(`0x${"11".repeat(32)}`);
const port = 18545 + Math.floor(Math.random() * 1000);
const url = `http://127.0.0.1:${port}`;
const chain = { ...foundry, rpcUrls: { default: { http: [url] } } };
const pub = createPublicClient({ chain, transport: http(url) });
const wallet = createWalletClient({ chain, transport: http(url), account: deployer });
const testClient = createTestClient({ chain, mode: "anvil", transport: http(url) });

let anvil: Subprocess | undefined;
let signal: Address, inbox: Address, mirror: Address, relay: Address;
const S = ready ? artifact("MockSignal") : undefined;
const I = ready ? artifact("MockInbox") : undefined;
const M = ready ? artifact("DavyLampMirror") : undefined;

async function deploy(a: { abi: Abi; bytecode: Hex }, args: unknown[] = []): Promise<Address> {
  const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode, args });
  const r = await pub.waitForTransactionReceipt({ hash });
  return getAddress(r.contractAddress!);
}

async function now(): Promise<bigint> {
  return (await pub.getBlock()).timestamp;
}

async function pass(mode: "auto" | "manual" | "status" = "auto"): Promise<TargetReport> {
  const deployment: Deployment = {
    network: "anvil",
    l1ChainId: 31337,
    lamp: signal,
    targets: [{ name: "L2", chainId: 31337, kind: "arbitrum", inbox, relay, mirror, rpcEnv: "L2_RPC_URL" }],
  };
  const t = await now();
  const env: KeeperEnv = {
    deployment,
    policy: defaultPolicy,
    l1Urls: [url],
    rpc: { L2_RPC_URL: [url] },
    account: keeper,
    // Chain time, which the test moves forward.
    now: () => t,
  };
  const report = await run(env, mode);
  return report.targets[0]!;
}

async function ticketCount(): Promise<bigint> {
  return (await pub.readContract({ address: inbox, abi: I!.abi, functionName: "ticketCount" })) as bigint;
}

/** Executes ticket `id` on the "L2" as the rollup would: a call from the relay's alias. */
async function deliver(id: bigint): Promise<void> {
  const t = (await pub.readContract({ address: inbox, abi: I!.abi, functionName: "ticket", args: [id] })) as {
    to: Address;
    data: Hex;
  };
  const alias = (await pub.readContract({ address: mirror, abi: M!.abi, functionName: "L1_RELAY_ALIAS" })) as Address;
  await testClient.impersonateAccount({ address: alias });
  await testClient.setBalance({ address: alias, value: parseEther("1") });
  const hash = await createWalletClient({ chain, transport: http(url) }).sendTransaction({
    account: alias,
    to: t.to,
    data: t.data,
  });
  await pub.waitForTransactionReceipt({ hash });
  await testClient.stopImpersonatingAccount({ address: alias });
}

async function setLamp(threat: number, warning: number): Promise<void> {
  const hash = await wallet.writeContract({
    address: signal,
    abi: S!.abi,
    functionName: "set",
    args: [threat, warning, await now()],
  });
  await pub.waitForTransactionReceipt({ hash });
}

async function warp(seconds: number): Promise<void> {
  await testClient.increaseTime({ seconds });
  await testClient.mine({ blocks: 1 });
}

describe.skipIf(!ready)("keeper against anvil", () => {
  beforeAll(async () => {
    anvil = spawn(["anvil", "--port", String(port), "--silent"], { stdout: "ignore", stderr: "ignore" });
    for (let i = 0; i < 50; i++) {
      try {
        await pub.getBlockNumber();
        break;
      } catch {
        await Bun.sleep(100);
      }
    }
    await testClient.setBalance({ address: keeper.address, value: parseEther("10") });
    signal = await deploy(S!);
    inbox = await deploy(I!);
    const nonce = await pub.getTransactionCount({ address: deployer.address });
    const predictedRelay = getContractAddress({ from: deployer.address, nonce: BigInt(nonce + 1) });
    mirror = await deploy(M!, [predictedRelay]);
    relay = await deploy(artifact("DavyLampArbitrumRelay"), [signal, inbox, mirror]);
    expect(relay).toBe(predictedRelay);
  });
  afterAll(() => anvil?.kill());

  test("a mirror that was never updated gets a heartbeat relay with a sufficient ticket", async () => {
    const r = await pass();
    if ("error" in r) throw new Error(r.error);
    expect(r.decision).toEqual({ relay: true, reason: "heartbeat" });
    expect(r.sent?.status).toBe("success");
    const t = (await pub.readContract({ address: inbox, abi: I!.abi, functionName: "ticket", args: [1n] })) as {
      from: Address;
      to: Address;
      excessFeeRefundAddress: Address;
      value: bigint;
    };
    expect(t.from).toBe(relay);
    expect(t.to).toBe(mirror);
    expect(t.excessFeeRefundAddress).toBe(keeper.address);
    expect(t.value).toBe(r.fees!.value);
    await deliver(1n);
    const again = await pass();
    expect("error" in again || again.decision).toEqual({ relay: false, why: "in-sync" });
  });

  test("status never sends", async () => {
    await setLamp(1, 1);
    const before = await ticketCount();
    const r = await pass("status");
    if ("error" in r) throw new Error(r.error);
    expect(r.decision).toEqual({ relay: true, reason: "change" });
    expect(r.sent).toBeUndefined();
    expect(await ticketCount()).toBe(before);
  });

  test("a level change is relayed once, then waits for the ticket", async () => {
    const r = await pass();
    if ("error" in r) throw new Error(r.error);
    expect(r.sent?.status).toBe("success");
    const count = await ticketCount();
    const second = await pass();
    if ("error" in second) throw new Error(second.error);
    expect(second.decision.relay).toBe(false);
    if (!second.decision.relay) expect(second.decision.why).toBe("pending");
    expect(await ticketCount()).toBe(count);
    await deliver(count);
    const mirrorThreat = await pub.readContract({ address: mirror, abi: M!.abi, functionName: "threatLevel" });
    expect(mirrorThreat).toBe(1);
    const third = await pass();
    expect("error" in third || third.decision).toEqual({ relay: false, why: "in-sync" });
  });

  test("a ticket that never lands is retried after the pending window and reported", async () => {
    await setLamp(1, 2);
    const first = await pass();
    if ("error" in first) throw new Error(first.error);
    expect(first.sent?.status).toBe("success");
    await warp(defaultPolicy.pendingSeconds + 60);
    const retry = await pass();
    if ("error" in retry) throw new Error(retry.error);
    expect(retry.decision).toEqual({ relay: true, reason: "change" });
    expect(retry.missed).toBe(first.sent!.hash);
    await deliver(await ticketCount());
  });

  test("an OP Stack target relays with no ETH and lands through the L2 messenger", async () => {
    // Base's side of the same flow: the relay goes through a messenger that records the message, and the
    // "L2" messenger at the real predeploy address delivers it with the relay as cross-domain sender.
    const L1M = artifact("MockL1Messenger", "DavyLampOpRelay.t.sol");
    const L2M = artifact("MockL2Messenger", "DavyLampOpRelay.t.sol");
    const predeploy: Address = "0x4200000000000000000000000000000000000007";
    await testClient.setCode({ address: predeploy, bytecode: L2M.deployed });
    const l1Messenger = await deploy(L1M);
    const nonce = await pub.getTransactionCount({ address: deployer.address });
    const predicted = getContractAddress({ from: deployer.address, nonce: BigInt(nonce + 1) });
    const opMirror = await deploy(artifact("DavyLampOpMirror"), [predicted]);
    const opRelay = await deploy(artifact("DavyLampOpRelay"), [signal, l1Messenger, opMirror]);
    expect(opRelay).toBe(predicted);

    const base = { name: "Base", chainId: 31337, kind: "op" as const, rpcEnv: "L2_RPC_URL" };
    const env: KeeperEnv = {
      deployment: {
        network: "anvil",
        l1ChainId: 31337,
        lamp: signal,
        targets: [{ ...base, messenger: l1Messenger, relay: opRelay, mirror: opMirror }],
      },
      policy: defaultPolicy,
      l1Urls: [url],
      rpc: { L2_RPC_URL: [url] },
      account: keeper,
    };
    const t = await now();
    const before = await pub.getBalance({ address: keeper.address });
    const r = (await run({ ...env, now: () => t }, "auto")).targets[0]!;
    if ("error" in r) throw new Error(r.error);
    expect(r.decision).toEqual({ relay: true, reason: "change" });
    expect(r.sent?.status).toBe("success");
    expect(r.fees?.value).toBe(0n);
    expect(r.fees?.l1Gas).toBeGreaterThan(0n);
    const receipt = await pub.getTransactionReceipt({ hash: r.sent!.hash as Hex });
    // Only gas left the keeper's wallet.
    const spent = before - (await pub.getBalance({ address: keeper.address }));
    expect(spent).toBe(receipt.gasUsed * receipt.effectiveGasPrice);

    const count = (await pub.readContract({ address: l1Messenger, abi: L1M.abi, functionName: "count" })) as bigint;
    const m = (await pub.readContract({
      address: l1Messenger,
      abi: L1M.abi,
      functionName: "sent",
      args: [count - 1n],
    })) as { from: Address; target: Address; data: Hex; minGasLimit: number };
    expect(m.from).toBe(opRelay);
    expect(m.target).toBe(opMirror);
    const hash = await wallet.writeContract({
      address: predeploy,
      abi: L2M.abi,
      functionName: "deliver",
      args: [m.from, m.target, m.data],
    });
    await pub.waitForTransactionReceipt({ hash });
    const again = (await run({ ...env, now: () => t }, "auto")).targets[0]!;
    expect("error" in again || again.decision).toEqual({ relay: false, why: "in-sync" });
  });

  test("heartbeat after a week without change; manual relay works when in sync", async () => {
    await warp(defaultPolicy.heartbeatSeconds);
    const r = await pass();
    if ("error" in r) throw new Error(r.error);
    expect(r.decision).toEqual({ relay: true, reason: "heartbeat" });
    await deliver(await ticketCount());
    await warp(defaultPolicy.pendingSeconds + 60);
    const m = await pass("manual");
    if ("error" in m) throw new Error(m.error);
    expect(m.decision).toEqual({ relay: true, reason: "manual" });
    expect(m.sent?.status).toBe("success");
  });
});
