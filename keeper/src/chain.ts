import { createWalletClient, type Account, type Address, type Hex, type PublicClient, type Transport } from "viem";
import { inboxAbi, mirrorAbi, opRelayAbi, relayAbi, signalAbi } from "./abi";
import type { Policy, Target } from "./config";
import { fees, type Fees, type LampState, type MirrorState, type RecentRelay } from "./decide";

export async function readLamp(l1: PublicClient, lamp: Address): Promise<LampState> {
  const [threat, warning, lastChange] = await Promise.all([
    l1.readContract({ address: lamp, abi: signalAbi, functionName: "threatLevel" }),
    l1.readContract({ address: lamp, abi: signalAbi, functionName: "warningLevel" }),
    l1.readContract({ address: lamp, abi: signalAbi, functionName: "lastChange" }),
  ]);
  return { threat, warning, lastChange };
}

export async function readMirror(l2: PublicClient, mirror: Address): Promise<MirrorState> {
  const read = <F extends "threatLevel" | "warningLevel" | "lastChange" | "observedAt" | "receivedAt">(f: F) =>
    l2.readContract({ address: mirror, abi: mirrorAbi, functionName: f });
  const [threat, warning, lastChange, observedAt, receivedAt] = await Promise.all([
    read("threatLevel"),
    read("warningLevel"),
    read("lastChange"),
    read("observedAt"),
    read("receivedAt"),
  ]);
  return { threat, warning, lastChange, observedAt, receivedAt };
}

/** The newest Relayed event in the last `lookbackBlocks` L1 blocks, from any sender. The two relay kinds emit
 *  different events (only the Arbitrum one carries a ticket id), so the target's kind picks the ABI. */
export async function latestRelay(
  l1: PublicClient,
  target: Pick<Target, "relay" | "kind">,
  lookbackBlocks: bigint,
): Promise<RecentRelay | null> {
  const head = await l1.getBlockNumber();
  const fromBlock = head > lookbackBlocks ? head - lookbackBlocks : 0n;
  const query = { address: target.relay, eventName: "Relayed" as const, fromBlock, toBlock: head };
  const logs =
    target.kind === "op"
      ? await l1.getContractEvents({ ...query, abi: opRelayAbi })
      : await l1.getContractEvents({ ...query, abi: relayAbi });
  const last = logs.at(-1);
  if (!last || last.blockNumber === null) return null;
  const block = await l1.getBlock({ blockNumber: last.blockNumber });
  return {
    threat: last.args.threatLevel ?? 0,
    warning: last.args.warningLevel ?? 0,
    lastChange: last.args.lastChange ?? 0n,
    timestamp: block.timestamp,
    txHash: last.transactionHash ?? "",
  };
}

/**
 * Prices one ticket from live fees: the Inbox's own submission-fee formula at the current L1 base fee, the
 * mirror's update gas estimated on L2 from the relay's alias (the sender the mirror accepts), and the L2
 * gas price. Margins come from the policy.
 */
export async function quote(l1: PublicClient, l2: PublicClient, target: Target, policy: Policy): Promise<Fees> {
  if (target.kind === "op") return quoteOp(l1, target);
  if (!target.inbox) throw new Error(`${target.name}: no inbox in the deployment file`);
  const inbox = target.inbox;
  const [payload, block, alias] = await Promise.all([
    l1.readContract({ address: target.relay, abi: relayAbi, functionName: "payload" }),
    l1.getBlock(),
    l2.readContract({ address: target.mirror, abi: mirrorAbi, functionName: "L1_RELAY_ALIAS" }),
  ]);
  const baseFee = block.baseFeePerGas ?? (await l1.getGasPrice());
  const length = BigInt((payload.length - 2) / 2);
  const [submission, gas, gasPrice] = await Promise.all([
    l1.readContract({
      address: inbox,
      abi: inboxAbi,
      functionName: "calculateRetryableSubmissionFee",
      args: [length, baseFee],
    }),
    // Raw call without fee fields: the alias holds no ETH, and a priced estimate would fail on balance.
    l2
      .request({ method: "eth_estimateGas", params: [{ from: alias, to: target.mirror, data: payload as Hex }] })
      .then((g) => BigInt(g)),
    l2.getGasPrice(),
  ]);
  return fees(submission, gas, gasPrice, policy);
}

/** OP Stack: no fee to price. The relay buys its fixed L2 gas with Ethereum gas, estimated here for the report. */
async function quoteOp(l1: PublicClient, target: Target): Promise<Fees> {
  const [gasLimit, l1Gas] = await Promise.all([
    l1.readContract({ address: target.relay, abi: opRelayAbi, functionName: "MIN_GAS_LIMIT" }),
    l1.estimateContractGas({ address: target.relay, abi: opRelayAbi, functionName: "relay" }),
  ]);
  return { maxSubmissionCost: 0n, gasLimit: BigInt(gasLimit), maxFeePerGas: 0n, value: 0n, l1Gas };
}

/** Sends the relay transaction on Ethereum and waits for it to be mined. */
export async function sendRelay(
  l1: PublicClient,
  l1Transport: Transport,
  account: Account,
  target: Target,
  f: Fees,
): Promise<{ hash: Hex; status: "success" | "reverted" }> {
  const wallet = createWalletClient({ account, transport: l1Transport });
  if (target.kind === "op") {
    const { request } = await l1.simulateContract({
      account,
      address: target.relay,
      abi: opRelayAbi,
      functionName: "relay",
    });
    const hash = await wallet.writeContract({ ...request, chain: null });
    const receipt = await l1.waitForTransactionReceipt({ hash, timeout: 180_000 });
    return { hash, status: receipt.status };
  }
  const { request } = await l1.simulateContract({
    account,
    address: target.relay,
    abi: relayAbi,
    functionName: "relay",
    args: [f.maxSubmissionCost, f.gasLimit, f.maxFeePerGas],
    value: f.value,
  });
  const hash = await wallet.writeContract({ ...request, chain: null });
  const receipt = await l1.waitForTransactionReceipt({ hash, timeout: 180_000 });
  return { hash, status: receipt.status };
}
