import { createPublicClient, http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { arbitrumSepolia } from 'viem/chains';
import {
  prepareChainConfig,
  createRollupPrepareDeploymentParamsConfig,
  createRollup,
} from '@arbitrum/chain-sdk';
import { sanitizePrivateKey, generateChainId } from '@arbitrum/chain-sdk/utils';
import { config } from 'dotenv';
config();

function withFallbackPrivateKey(privateKey: string | undefined): `0x${string}` {
  if (typeof privateKey === 'undefined' || privateKey === '') {
    return generatePrivateKey();
  }

  return sanitizePrivateKey(privateKey);
}

if (typeof process.env.DEPLOYER_PRIVATE_KEY === 'undefined') {
  throw new Error(`Please provide the "DEPLOYER_PRIVATE_KEY" environment variable`);
}

if (typeof process.env.PARENT_CHAIN_RPC === 'undefined' || process.env.PARENT_CHAIN_RPC === '') {
  console.warn(
    `Warning: you may encounter timeout errors while running the script with the default rpc endpoint. Please provide the "PARENT_CHAIN_RPC" environment variable instead.`,
  );
}

// load or generate a random batch poster account
const batchPosterPrivateKey = withFallbackPrivateKey(process.env.BATCH_POSTER_PRIVATE_KEY);
const batchPoster = privateKeyToAccount(batchPosterPrivateKey).address;

// load or generate a random validator account
const validatorPrivateKey = withFallbackPrivateKey(process.env.VALIDATOR_PRIVATE_KEY);
const validator = privateKeyToAccount(validatorPrivateKey).address;

// set the parent chain and create a public client for it
const parentChain = arbitrumSepolia;
const parentChainPublicClient = createPublicClient({
  chain: parentChain,
  transport: http(process.env.PARENT_CHAIN_RPC),
});

// load the deployer account
const deployer = privateKeyToAccount(sanitizePrivateKey(process.env.DEPLOYER_PRIVATE_KEY));

// set the rollup creator version ('v2.1' | 'v3.2')
const rollupCreatorVersion = 'v2.1' as const;
 

async function main() {
  // generate a random chain id
  const chainId = generateChainId();

  const createRollupConfig = createRollupPrepareDeploymentParamsConfig(parentChainPublicClient, {
    chainId: BigInt(chainId),
    owner: deployer.address,
    chainConfig: prepareChainConfig({
      chainId,
      arbitrum: {
        InitialChainOwner: deployer.address,
        DataAvailabilityCommittee: true,
      },
    }),
    confirmPeriodBlocks: 1n,          // ✅ minimum, saves nothing on deploy but reduces staking period
    baseStake: 1n,                    // ✅ 1 wei instead of 1 ETH — huge saving for validator
  }, rollupCreatorVersion);
    // --- optional overrides ---
    // confirmPeriodBlocks: 45818n,       // blocks until assertion is confirmed (default: ~7 days on mainnet, ~30 min on testnet)
    // challengeGracePeriodBlocks: 200n,  // (v3.2 only) extra grace period for challenges
    // minimumAssertionPeriod: 75n,       // (v3.2 only) min blocks between assertions
    // validatorAfkBlocks: 201600n,       // (v3.2 only) blocks before validator is considered AFK
    // baseStake: 1000000000000000000n,   // minimum stake in wei (default: 1 ETH)
    // stakeToken: '0xYourTokenAddress',  // (v3.2 only) ERC-20 address used for staking
    // loserStakeEscrow: '0xYourAddress', // address that receives loser's stake
    // sequencerInboxMaxTimeVariation: {  // 3 days
    //   delayBlocks: 5760n,
    //   futureBlocks: 48n,
    //   delaySeconds: 86400n,
    //   futureSeconds: 3600n,
    // },
  // }, rollupCreatorVersion);

  try {
    await createRollup({
      params: {
        config: createRollupConfig,
        batchPosters: [batchPoster],
        validators: [validator],
        deployFactoriesToL2: false,   // ✅ skips deploying factories to L2, saves gas
      },
      account: deployer,
      parentChainPublicClient,
      rollupCreatorVersion,
    });
  } catch (error) {
    console.error(`Rollup creation failed with error: ${error}`);
  }
}

main();
