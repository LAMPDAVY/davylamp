import { parseAbi } from "viem";

export const signalAbi = parseAbi([
  "function threatLevel() view returns (uint8)",
  "function warningLevel() view returns (uint8)",
  "function lastChange() view returns (uint64)",
]);

export const mirrorAbi = parseAbi([
  "function threatLevel() view returns (uint8)",
  "function warningLevel() view returns (uint8)",
  "function lastChange() view returns (uint64)",
  "function observedAt() view returns (uint64)",
  "function receivedAt() view returns (uint64)",
  "function L1_RELAY() view returns (address)",
  "function L1_RELAY_ALIAS() view returns (address)",
  "function update(uint8 threat, uint8 warning, uint64 lampLastChange, uint64 l1ObservedAt)",
]);

export const relayAbi = parseAbi([
  "function LAMP() view returns (address)",
  "function INBOX() view returns (address)",
  "function MIRROR() view returns (address)",
  "function payload() view returns (bytes)",
  "function relay(uint256 maxSubmissionCost, uint256 gasLimit, uint256 maxFeePerGas) payable returns (uint256)",
  "event Relayed(uint256 indexed ticketId, uint8 threatLevel, uint8 warningLevel, uint64 lastChange)",
]);

/** DavyLampOpRelay: no fee arguments, the L2 gas is bought with Ethereum gas inside the deposit. */
export const opRelayAbi = parseAbi([
  "function LAMP() view returns (address)",
  "function MESSENGER() view returns (address)",
  "function MIRROR() view returns (address)",
  "function MIN_GAS_LIMIT() view returns (uint32)",
  "function payload() view returns (bytes)",
  "function relay()",
  "event Relayed(uint8 threatLevel, uint8 warningLevel, uint64 lastChange)",
]);

export const inboxAbi = parseAbi([
  "function calculateRetryableSubmissionFee(uint256 dataLength, uint256 baseFee) view returns (uint256)",
]);
