// Contracts for Dark Vault's onchain lots on the Reactive Network.
//
// They are deployed from a browser wallet (deploy/index.html), so no private
// key is ever written here.
require("@nomicfoundation/hardhat-toolbox");
const { subtask } = require("hardhat/config");
const { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } = require("hardhat/builtin-tasks/task-names");

const SOLC = "0.8.30";

// HARDHAT_SOLCJS=1 compiles with the solc package from npm instead of
// downloading the compiler, for machines that can't reach binaries.soliditylang.org.
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async (args, hre, runSuper) => {
  if (!process.env.HARDHAT_SOLCJS) return runSuper();
  const solc = require("solc");
  return { compilerPath: require.resolve("solc/soljson.js"), isSolcJs: true, version: args.solcVersion, longVersion: solc.version() };
});

module.exports = {
  solidity: { version: SOLC, settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "cancun" } },
};
