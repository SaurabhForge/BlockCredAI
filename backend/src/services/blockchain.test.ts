import assert from "node:assert/strict";
import test from "node:test";
import { ethers } from "ethers";
import { parseChainHistory, formatJobRecord } from "./blockchain";
import { blockCredAiAbi } from "./blockCredAiAbi";

test("parseChainHistory correctly unwraps ethers v6 tuple array and maps all job records", () => {
  const iface = new ethers.Interface(blockCredAiAbi);
  const fragment = iface.getFunction("getEmployeeHistory")!;

  const sampleJobs = [
    [
      1n,
      "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      "Software Engineer at Google LLC",
      1622505600n,
      1693440000n,
      "QmHash123",
      1n,
    ],
    [
      2n,
      "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      "Senior Developer at TechCorp — Backend Node.js",
      1693526400n,
      1735603200n,
      "",
      2n,
    ],
  ];

  const encoded = iface.encodeFunctionResult(fragment, [sampleJobs]);
  const rawDecodedResult = iface.decodeFunctionResult(fragment, encoded);

  const parsed = parseChainHistory(rawDecodedResult);

  assert.equal(parsed.length, 2, "Should parse exactly 2 records");

  assert.equal(parsed[0].jobId, 1);
  assert.equal(parsed[0].employer, "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
  assert.equal(parsed[0].employee, "0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
  assert.equal(parsed[0].jobDetails, "Software Engineer at Google LLC");
  assert.equal(parsed[0].startDate, 1622505600);
  assert.equal(parsed[0].endDate, 1693440000);
  assert.equal(parsed[0].ipfsHash, "QmHash123");
  assert.equal(parsed[0].tokenId, 1);

  assert.equal(parsed[1].jobId, 2);
  assert.equal(parsed[1].jobDetails, "Senior Developer at TechCorp — Backend Node.js");
  assert.equal(parsed[1].tokenId, 2);
});

test("parseChainHistory returns empty array for 0 on-chain records without NaN dummy entries", () => {
  const iface = new ethers.Interface(blockCredAiAbi);
  const fragment = iface.getFunction("getEmployeeHistory")!;

  const encoded = iface.encodeFunctionResult(fragment, [[]]);
  const rawDecodedResult = iface.decodeFunctionResult(fragment, encoded);

  const parsed = parseChainHistory(rawDecodedResult);
  assert.equal(parsed.length, 0, "Should return empty array when wallet has no on-chain records");
});
