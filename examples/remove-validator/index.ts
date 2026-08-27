import { Chain, createPublicClient, http, Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { arbitrumSepolia } from 'viem/chains';
import {
  createRollupFetchTransactionHash,
  createRollupPrepareTransactionReceipt,
  rollupAdminLogicPublicActions,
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

if (typeof process.env.VALIDATOR_ADDRESS_TO_REMOVE === 'undefined') {
  throw new Error(`Please provide the "VALIDATOR_ADDRESS_TO_REMOVE" environment variable`);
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
const parentChain = arbitrumSepolia;
const parentChainPublicClient = createPublicClient({
  chain: parentChain,
  transport: http(process.env.PARENT_CHAIN_RPC),
}).extend(
  rollupAdminLogicPublicActions({
    rollup: process.env.ROLLUP_ADDRESS as Address,
  }),
);

// load the rollup owner account
const rollupOwner = privateKeyToAccount(sanitizePrivateKey(process.env.ROLLUP_OWNER_PRIVATE_KEY));

async function main() {
  //
  // Parent chain
  // ------------
  //
  // get the core contracts
  console.log('Fetching UpgradeExecutor address in the parent chain...');
  const transactionHash = await createRollupFetchTransactionHash({
    rollup: process.env.ROLLUP_ADDRESS as Address,
    publicClient: parentChainPublicClient,
  });
  const transactionReceipt = createRollupPrepareTransactionReceipt(
    await parentChainPublicClient.getTransactionReceipt({ hash: transactionHash }),
  );
  const coreContracts = transactionReceipt.getCoreContracts();
  console.log(`UpgradeExecutor address: ${coreContracts.upgradeExecutor}`);

  // the validator to remove — status set to false to revoke validator role
  const validatorsToRemove = [process.env.VALIDATOR_ADDRESS_TO_REMOVE as Address];
  const validatorStatus = [false];

  // check the current status of the address before executing
  const beforeStatus = await parentChainPublicClient.rollupAdminLogicReadContract({
    functionName: 'isValidator',
    args: [validatorsToRemove[0]],
  });
  console.log(
    `Before executing, the address ${validatorsToRemove[0]} status in validator list is ${beforeStatus}`,
  );

  if (!beforeStatus) {
    console.log(`Address ${validatorsToRemove[0]} is not currently a validator. Nothing to do.`);
    return;
  }

  // prepare remove validator transaction request
  const removeValidatorTransactionRequest =
    await parentChainPublicClient.rollupAdminLogicPrepareTransactionRequest({
      functionName: 'setValidator',
      args: [
        validatorsToRemove, // validator address list
        validatorStatus, // false = revoke validator role
      ],
      upgradeExecutor: coreContracts.upgradeExecutor,
      account: rollupOwner.address,
    });

  // sign and send the transaction
  const removeValidatorTransactionHash = await parentChainPublicClient.sendRawTransaction({
    serializedTransaction: await rollupOwner.signTransaction(removeValidatorTransactionRequest),
  });

  // wait for transaction receipt
  const removeValidatorTransactionReceipt = await parentChainPublicClient.waitForTransactionReceipt(
    {
      hash: removeValidatorTransactionHash,
    },
  );

  console.log(
    `Validator removed in ${getBlockExplorerUrl(parentChain)}/tx/${
      removeValidatorTransactionReceipt.transactionHash
    }`,
  );

  // verify the validator was removed
  const afterStatus = await parentChainPublicClient.rollupAdminLogicReadContract({
    functionName: 'isValidator',
    args: [validatorsToRemove[0]],
    rollup: coreContracts.rollup,
  });

  console.log(
    `After executing, the address ${validatorsToRemove[0]} status in validator list is ${afterStatus}`,
  );
}

main();
