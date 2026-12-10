import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { getBytes, hexlify, ZeroAddress, ZeroHash } from 'ethers';
import { network } from 'hardhat';

const sourceDigest = 'b8583a9f2eb4435537e3fba9afacc79578e2efcb39ebf9eed1a72753787c57b7';
const version1Digest = '5930061ca9573eaa3a2efb2bda223fd418c76c9d6944677c9f2862fc57b20b8d';
const version2Digest = 'e588d23474f00d866543df6c3667ae98fb5d37862b4ea69b3549d023900bb4c0';
const version1 = `0x${version1Digest}`;
const version2 = `0x${version2Digest}`;
const alternateVersion = `0x${createHash('sha256').update('synthetic alternate version').digest('hex')}`;

async function fixture(t) {
  const connection = await network.create('default');
  t.after(() => connection.close());
  const { ethers, provider } = connection;
  const [deployer, admin, writer, other] = await ethers.getSigners();
  const factory = await ethers.getContractFactory('CareProofAnchor', deployer);
  const contract = await factory.deploy(admin.address, writer.address);
  await contract.waitForDeployment();
  return { contract, factory, admin, writer, other, provider };
}

async function expectRevert(operation, contract, name, args = []) {
  const expected = contract.interface.encodeErrorResult(name, args);
  await assert.rejects(operation, (error) => {
    const data = error.data ?? error.info?.error?.data;
    assert.equal(typeof data === 'string' ? data : data?.data, expected);
    return true;
  });
}

function digestFixture(layer, fields) {
  const salt = '00112233445566778899aabbccddeeff';
  const encoded = JSON.stringify([layer, salt, fields]);
  return createHash('sha256').update(encoded, 'utf8').digest('hex');
}

test('合成紀錄的 SHA-256 轉為 bytes32 後可登記 V1、V2 並查回 V2 的事件', async (t) => {
  const { contract, writer, other } = await fixture(t);
  assert.equal(digestFixture('source', [{ durationMinutes: 20, gap: { fromMinute: 8, toMinute: 12 } }]), sourceDigest);
  assert.equal(digestFixture('version', [
    'v1', null, '2026-11-18T10:00:02+08:00', 'demo-device', 'imported', sourceDigest, null, null,
  ]), version1Digest);
  assert.equal(digestFixture('version', [
    'v2', 'v1', '2026-11-19T09:00:00+08:00', 'demo-care', 'accepted', sourceDigest, version1Digest,
    ['CARE-001', 'accepted', 'strap loose', 'demo-care', '2026-11-19T18:00:00+08:00'],
  ]), version2Digest);

  assert.deepEqual(Array.from(await contract.getAnchor(version1)), [false, ZeroHash]);
  const writerContract = contract.connect(writer);
  const firstHash = hexlify(getBytes(version1));
  const secondHash = hexlify(getBytes(version2));
  await (await writerContract.anchor(firstHash, ZeroHash)).wait();
  const receipt = await (await writerContract.anchor(secondHash, firstHash)).wait();

  assert.deepEqual(Array.from(await contract.connect(other).getAnchor(firstHash)), [true, ZeroHash]);
  assert.deepEqual(Array.from(await contract.connect(other).getAnchor(secondHash)), [true, firstHash]);
  const events = await contract.queryFilter(contract.filters.Anchored(secondHash));
  assert.equal(events.length, 1);
  assert.equal(events[0].transactionHash, receipt.hash);
  assert.deepEqual(Array.from(events[0].args), [secondHash, firstHash]);
});

test('部署時拒絕零地址的管理者或寫入者', async (t) => {
  const { contract, factory, admin, writer } = await fixture(t);
  await expectRevert(() => factory.deploy(ZeroAddress, writer.address), contract, 'ZeroRoleAccount', [ZeroHash]);
  await expectRevert(() => factory.deploy(admin.address, ZeroAddress), contract, 'ZeroRoleAccount', [await contract.WRITER_ROLE()]);
});

test('寫入角色可由管理者授予與撤回，管理者本身也需要寫入角色', async (t) => {
  const { contract, admin, writer, other } = await fixture(t);
  const writerRole = await contract.WRITER_ROLE();
  const managed = contract.connect(admin);

  for (const signer of [admin, other]) {
    await expectRevert(() => contract.connect(signer).anchor.staticCall(version1, ZeroHash),
      contract, 'AccessControlUnauthorizedAccount', [signer.address, writerRole]);
  }

  await (await contract.connect(writer).anchor(version1, ZeroHash)).wait();
  await (await managed.revokeRole(writerRole, writer.address)).wait();
  await expectRevert(() => contract.connect(writer).anchor.staticCall(version2, version1),
    contract, 'AccessControlUnauthorizedAccount', [writer.address, writerRole]);
  assert.deepEqual(Array.from(await contract.getAnchor(version1)), [true, ZeroHash]);
  assert.deepEqual(Array.from(await contract.getAnchor(version2)), [false, ZeroHash]);

  await (await managed.grantRole(writerRole, other.address)).wait();
  await (await contract.connect(other).anchor(version2, version1)).wait();
  assert.deepEqual(Array.from(await contract.getAnchor(version2)), [true, version1]);
});

test('拒絕零值、未登記前版與重複寫入，並保留原有版本資料', async (t) => {
  const { contract, writer } = await fixture(t);
  const registeredByWriter = contract.connect(writer);
  await expectRevert(() => registeredByWriter.anchor.staticCall(ZeroHash, ZeroHash), contract, 'ZeroVersionHash');
  await expectRevert(() => registeredByWriter.anchor.staticCall(version2, version1),
    contract, 'PreviousVersionNotAnchored', [version1]);

  await (await registeredByWriter.anchor(version1, ZeroHash)).wait();
  await (await registeredByWriter.anchor(version2, version1)).wait();
  await expectRevert(() => registeredByWriter.anchor.staticCall(version2, ZeroHash),
    contract, 'VersionAlreadyAnchored', [version2]);
  await expectRevert(() => registeredByWriter.anchor.staticCall(alternateVersion, version1),
    contract, 'PreviousVersionHasSuccessor', [version1]);
  assert.deepEqual(Array.from(await contract.getAnchor(version2)), [true, version1]);
  assert.deepEqual(Array.from(await contract.getAnchor(alternateVersion)), [false, ZeroHash]);
});

test('不同場次可各自登記首版', async (t) => {
  const { contract, writer } = await fixture(t);
  const registeredByWriter = contract.connect(writer);
  for (const root of [version1, alternateVersion]) {
    await (await registeredByWriter.anchor(root, ZeroHash)).wait();
    assert.deepEqual(Array.from(await contract.getAnchor(root)), [true, ZeroHash]);
  }
  await (await registeredByWriter.anchor(version2, alternateVersion)).wait();
  assert.deepEqual(Array.from(await contract.getAnchor(version2)), [true, alternateVersion]);
});

test('兩個寫入者同時登記同一前版的後繼時，只有一筆交易成功', async (t) => {
  const { contract, admin, writer, other, provider } = await fixture(t);
  await (await contract.connect(admin).grantRole(await contract.WRITER_ROLE(), other.address)).wait();
  await (await contract.connect(writer).anchor(version1, ZeroHash)).wait();

  await provider.request({ method: 'evm_setAutomine', params: [false] });
  try {
    const transactions = await Promise.all([
      contract.connect(writer).anchor(version2, version1, { gasLimit: 150_000 }),
      contract.connect(other).anchor(alternateVersion, version1, { gasLimit: 150_000 }),
    ]);
    await provider.request({ method: 'evm_mine', params: [] });
    const receipts = await Promise.all(transactions.map(({ hash }) => provider.request({
      method: 'eth_getTransactionReceipt', params: [hash],
    })));
    assert.deepEqual(receipts.map(({ status }) => status).sort(), ['0x0', '0x1']);
    const entries = await Promise.all([version2, alternateVersion].map((hash) => contract.getAnchor(hash)));
    const winners = entries.filter(({ exists }) => exists);
    assert.equal(winners.length, 1);
    assert.equal(winners[0].previousVersionHash, version1);
  } finally {
    await provider.request({ method: 'evm_setAutomine', params: [true] });
  }
});
