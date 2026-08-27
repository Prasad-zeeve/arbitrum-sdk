import { Address, Chain, createPublicClient, defineChain, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { arbitrum } from 'viem/chains';
import {
  createRollupFetchTransactionHash,
  createRollupPrepareTransactionReceipt,
  createTokenBridgeFetchTokenBridgeContracts,
  UPGRADE_EXECUTOR_ROLE_EXECUTOR,
  upgradeExecutorFetchPrivilegedAccounts,
  upgradeExecutorPrepareRemoveExecutorTransactionRequest,
} from '@arbitrum/chain-sdk';
import { sanitizePrivateKey } from '@arbitrum/chain-sdk/utils';
import { config } from 'dotenv';

config();

function getBlockExplorerUrl(chain: Chain) {
  return chain.blockExplorers?.default.url;
}

if (typeof process.env.ROLLUP_OWNER_PRIVATE_KEY === 'undefined') {
  throw new Error(`Please provide the "ROLLUP_OWNER_PRIVATE_KEY" environment variable`);
}

if (typeof process.env.ROLLUP_ADDRESS === 'undefined') {
  throw new Error(`Please provide the "ROLLUP_ADDRESS" environment variable`);
}

if (typeof process.env.EXECUTOR_ACCOUNT_ADDRESS_TO_REMOVE === 'undefined') {
  throw new Error(`Please provide the "EXECUTOR_ACCOUNT_ADDRESS_TO_REMOVE" environment variable`);
}

if (typeof process.env.ORBIT_CHAIN_ID === 'undefined') {
  throw new Error(`Please provide the "ORBIT_CHAIN_ID" environment variable`);
}

if (typeof process.env.ORBIT_CHAIN_RPC === 'undefined') {
  throw new Error(`Please provide the "ORBIT_CHAIN_RPC" environment variable`);
}

if (typeof process.env.PARENT_CHAIN_RPC === 'undefined' || process.env.PARENT_CHAIN_RPC === '') {
  console.warn(
    `Warning: you may encounter timeout errors while running the script with the default rpc endpoint. Please provide the "PARENT_CHAIN_RPC" environment variable instead.`,
  );
}

// set the parent chain and create a public client for it
const parentChain = arbitrum;
const parentChainPublicClient = createPublicClient({
  chain: parentChain,
  transport: http(process.env.PARENT_CHAIN_RPC),
});

// define chain config for the Orbit chain
const orbitChain = defineChain({
  id: Number(process.env.ORBIT_CHAIN_ID),
  network: 'Orbit chain',
  name: 'orbit',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: {
    default: {
      http: [process.env.ORBIT_CHAIN_RPC],
    },
    public: {
      http: [process.env.ORBIT_CHAIN_RPC],
    },
  },
  testnet: true,
});
const orbitChainPublicClient = createPublicClient({ chain: orbitChain, transport: http() });

// load the account that currently has the executor role
const rollupOwner = privateKeyToAccount(sanitizePrivateKey(process.env.ROLLUP_OWNER_PRIVATE_KEY));
const upgradeExecutorRoleReadAbi = parseAbi([
  'function hasRole(bytes32 role, address account) view returns (bool)',
]);

async function main() {
  const executorAccountToRemove = process.env.EXECUTOR_ACCOUNT_ADDRESS_TO_REMOVE as Address;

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

  const hasParentChainExecutorRole = await parentChainPublicClient.readContract({
    address: coreContracts.upgradeExecutor,
    abi: upgradeExecutorRoleReadAbi,
    functionName: 'hasRole',
    args: [UPGRADE_EXECUTOR_ROLE_EXECUTOR, executorAccountToRemove],
  });

  if (hasParentChainExecutorRole) {
    console.log(
      `Removing the executor role from ${executorAccountToRemove} in the parent chain (${UPGRADE_EXECUTOR_ROLE_EXECUTOR})`,
    );
    const removeExecutorTransactionRequest =
      await upgradeExecutorPrepareRemoveExecutorTransactionRequest({
        account: executorAccountToRemove,
        upgradeExecutorAddress: coreContracts.upgradeExecutor,
        executorAccountAddress: rollupOwner.address,
        publicClient: parentChainPublicClient,
      });

    const removeExecutorTransactionHash = await parentChainPublicClient.sendRawTransaction({
      serializedTransaction: await rollupOwner.signTransaction(removeExecutorTransactionRequest),
    });

    const removeExecutorTransactionReceipt =
      await parentChainPublicClient.waitForTransactionReceipt({
        hash: removeExecutorTransactionHash,
      });
    console.log(
      `Executor account removed in ${getBlockExplorerUrl(parentChain)}/tx/${
        removeExecutorTransactionReceipt.transactionHash
      }`,
    );
  } else {
    console.log(
      `Account ${executorAccountToRemove} no longer has the executor role in the parent chain. Skipping.`,
    );
  }

  // verify that the account has been removed from the list of privileged accounts
  console.log('Fetching current privileged accounts in the parent chain...');
  const privilegedAccounts = await upgradeExecutorFetchPrivilegedAccounts({
    upgradeExecutorAddress: coreContracts.upgradeExecutor,
    publicClient: parentChainPublicClient,
  });
  console.log(privilegedAccounts);

  //
  // Orbit chain
  // -----------
  //
  // get the token bridge contracts (including the UpgradeExecutor)
  console.log('Fetching UpgradeExecutor address in the Orbit chain...');
  const inbox = await parentChainPublicClient.readContract({
    address: process.env.ROLLUP_ADDRESS as Address,
    abi: parseAbi(['function inbox() view returns (address)']),
    functionName: 'inbox',
  });
  const tokenBridgeContracts = await createTokenBridgeFetchTokenBridgeContracts({
    inbox,
    parentChainPublicClient,
  });
  const orbitChainUpgradeExecutor = tokenBridgeContracts.orbitChainContracts.upgradeExecutor;
  console.log(`UpgradeExecutor address: ${orbitChainUpgradeExecutor}`);

  const hasOrbitChainExecutorRole = await orbitChainPublicClient.readContract({
    address: orbitChainUpgradeExecutor,
    abi: upgradeExecutorRoleReadAbi,
    functionName: 'hasRole',
    args: [UPGRADE_EXECUTOR_ROLE_EXECUTOR, executorAccountToRemove],
  });

  if (hasOrbitChainExecutorRole) {
    console.log(
      `Removing the executor role from ${executorAccountToRemove} in the Orbit chain (${UPGRADE_EXECUTOR_ROLE_EXECUTOR})`,
    );
    const removeExecutorTransactionRequestOnOrbitChain =
      await upgradeExecutorPrepareRemoveExecutorTransactionRequest({
        account: executorAccountToRemove,
        upgradeExecutorAddress: orbitChainUpgradeExecutor,
        executorAccountAddress: rollupOwner.address,
        publicClient: orbitChainPublicClient,
      });

    const removeExecutorTransactionHashOnOrbitChain =
      await orbitChainPublicClient.sendRawTransaction({
        serializedTransaction: await rollupOwner.signTransaction(
          removeExecutorTransactionRequestOnOrbitChain,
        ),
      });

    const removeExecutorTransactionReceiptOnOrbitChain =
      await orbitChainPublicClient.waitForTransactionReceipt({
        hash: removeExecutorTransactionHashOnOrbitChain,
      });
    console.log(
      `Executor account removed in ${getBlockExplorerUrl(orbitChain)}/tx/${
        removeExecutorTransactionReceiptOnOrbitChain.transactionHash
      }`,
    );
  } else {
    console.log(
      `Account ${executorAccountToRemove} no longer has the executor role in the Orbit chain. Skipping.`,
    );
  }

  // verify that the account has been removed from the list of privileged accounts
  console.log('Fetching current privileged accounts in the Orbit chain...');
  const privilegedAccountsOnOrbitChain = await upgradeExecutorFetchPrivilegedAccounts({
    upgradeExecutorAddress: orbitChainUpgradeExecutor,
    publicClient: orbitChainPublicClient,
  });
  console.log(privilegedAccountsOnOrbitChain);
}

main();
