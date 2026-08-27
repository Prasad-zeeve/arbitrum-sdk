import { createPublicClient, http, Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { mainnet } from 'viem/chains';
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
 
if (typeof process.env.CUSTOM_FEE_TOKEN_ADDRESS === 'undefined') {
  throw new Error(`Please provide the "CUSTOM_FEE_TOKEN_ADDRESS" environment variable`);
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
const parentChain = mainnet;
const parentChainPublicClient = createPublicClient({
  chain: parentChain,
  transport: http(process.env.PARENT_CHAIN_RPC),
});
 
// load the deployer account
const deployer = privateKeyToAccount(sanitizePrivateKey(process.env.DEPLOYER_PRIVATE_KEY));
 
// set the rollup creator version ('v2.1' | 'v3.2')
const rollupCreatorVersion = 'v3.2' as const;
 
async function main() {
  // generate a random chain id
  const chainId = 6623;
  // set the custom fee token
  const nativeToken: Address = process.env.CUSTOM_FEE_TOKEN_ADDRESS as `0x${string}`;
 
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
    // --- optional overrides ---
    confirmPeriodBlocks: 45818n,          // blocks until assertion is confirmed (default: ~7 days on mainnet, ~30 min on testnet)
    // challengeGracePeriodBlocks: 200n,  // (v3.2 only) extra grace period for challenges
    // minimumAssertionPeriod: 75n,       // (v3.2 only) min blocks between assertions
    // validatorAfkBlocks: 201600n,       // (v3.2 only) blocks before validator is considered AFK
    baseStake: 10000000000000000000000n,  // minimum stake in wei (10000 ETH)
    stakeToken: '0x36a72D42468eAffd5990Ddbd5056A0eC615B0bd4',               // (v3.2 only) ERC-20 address used for staking
    loserStakeEscrow: '0x1a50E3dA87d2038945c87b567aBe8e4ace0f5785', // address that receives loser's stake
    // sequencerInboxMaxTimeVariation: {  // 3 days
    //   delayBlocks: 5760n,
    //   futureBlocks: 48n,
    //   delaySeconds: 86400n,
    //   futureSeconds: 3600n,
    // },
  }, rollupCreatorVersion);
 
  try {
    await createRollup({
      params: {
        config: createRollupConfig,
        batchPosters: [batchPoster],
        validators: [validator],
        nativeToken,
        // --- optional deployment params ---
        // deployFactoriesToL2: true,              // whether to deploy token bridge factories to L2
        // maxFeePerGasForRetryables: 100000000n,  // max fee per gas for L2 retryable tickets
        // batchPosterManager: '0xYourAddress',    // address that can manage batch posters
        // feeTokenPricer: '0xYourAddress',        // custom fee token pricer contract
        // customOsp: '0xYourAddress',             // custom one-step proof entry contract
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