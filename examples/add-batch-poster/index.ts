import { Chain, createPublicClient, http, Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import {
  createRollupFetchTransactionHash,
  createRollupPrepareTransactionReceipt,
  sequencerInboxActions,
} from '@arbitrum/chain-sdk';
import { sanitizePrivateKey } from '@arbitrum/chain-sdk/utils';
import { config } from 'dotenv';
config();

if (typeof process.env.ROLLUP_ADDRESS === 'undefined') {
  throw new Error(`Please provide the "ROLLUP_ADDRESS" environment variable`);
}

if (typeof process.env.ROLLUP_OWNER_PRIVATE_KEY === 'undefined') {
  throw new Error(`Please provide the "ROLLUP_OWNER_PRIVATE_KEY" environment variable`);
}

if (typeof process.env.NEW_BATCH_POSTER_ADDRESS === 'undefined') {
  throw new Error(`Please provide the "NEW_BATCH_POSTER_ADDRESS" environment variable`);
}

if (typeof process.env.PARENT_CHAIN_RPC === 'undefined' || process.env.PARENT_CHAIN_RPC === '') {
  console.warn(
    `Warning: you may encounter timeout errors while running the script with the default rpc endpoint. Please provide the "PARENT_CHAIN_RPC" environment variable instead.`,
  );
}

function getBlockExplorerUrl(chain: Chain) {
  return chain.blockExplorers?.default.url;
}

// set the parent chain and create a public client for it
const parentChain = sepolia
const parentChainPublicClient = createPublicClient({
  chain: parentChain,
  transport: http(process.env.PARENT_CHAIN_RPC),
});

// load the rollup owner account
const rollupOwner = privateKeyToAccount(sanitizePrivateKey(process.env.ROLLUP_OWNER_PRIVATE_KEY));

async function main() {
  //
  // Parent chain
  // ------------
  //
  // get the core contracts (includes sequencerInbox and upgradeExecutor)
  console.log('Fetching core contracts from the parent chain...');
  const transactionHash = process.env.ROLLUP_CREATION_TRANSACTION_HASH
    ? (process.env.ROLLUP_CREATION_TRANSACTION_HASH as `0x${string}`)
    : await createRollupFetchTransactionHash({
        rollup: process.env.ROLLUP_ADDRESS as Address,
        publicClient: parentChainPublicClient,
      });
  const transactionReceipt = createRollupPrepareTransactionReceipt(
    await parentChainPublicClient.getTransactionReceipt({ hash: transactionHash }),
  );
  const coreContracts = transactionReceipt.getCoreContracts();
  console.log(`SequencerInbox address: ${coreContracts.sequencerInbox}`);
  console.log(`UpgradeExecutor address: ${coreContracts.upgradeExecutor}`);

  const newBatchPoster = process.env.NEW_BATCH_POSTER_ADDRESS as Address;

  const sequencerInboxPublicClient = parentChainPublicClient.extend(
    sequencerInboxActions({
      sequencerInbox: coreContracts.sequencerInbox,
    }),
  );

  // check the current batch poster status before executing
  const beforeStatus = await sequencerInboxPublicClient.sequencerInboxReadContract({
    functionName: 'isBatchPoster',
    args: [newBatchPoster],
  });
  console.log(
    `Before executing, the address ${newBatchPoster} batch poster status is ${beforeStatus}`,
  );

  if (beforeStatus) {
    console.log(`Address ${newBatchPoster} is already a batch poster. Nothing to do.`);
    return;
  }

  // prepare the setIsBatchPoster transaction request via the UpgradeExecutor
  const addBatchPosterTransactionRequest =
    await sequencerInboxPublicClient.sequencerInboxPrepareTransactionRequest({
      functionName: 'setIsBatchPoster',
      args: [newBatchPoster, true],
      upgradeExecutor: coreContracts.upgradeExecutor,
      account: rollupOwner.address,
    });

  // sign and send the transaction
  const addBatchPosterTransactionHash = await parentChainPublicClient.sendRawTransaction({
    serializedTransaction: await rollupOwner.signTransaction(addBatchPosterTransactionRequest),
  });

  // wait for transaction receipt
  const addBatchPosterTransactionReceipt = await parentChainPublicClient.waitForTransactionReceipt({
    hash: addBatchPosterTransactionHash,
  });

  console.log(
    `Batch poster added in ${getBlockExplorerUrl(parentChain)}/tx/${
      addBatchPosterTransactionReceipt.transactionHash
    }`,
  );

  // verify the address is now a batch poster
  const afterStatus = await sequencerInboxPublicClient.sequencerInboxReadContract({
    functionName: 'isBatchPoster',
    args: [newBatchPoster],
  });
  console.log(
    `After executing, the address ${newBatchPoster} batch poster status is ${afterStatus}`,
  );
}

main();
