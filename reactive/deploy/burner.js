// A throwaway testnet wallet for the deploy page and for trying a sale end to
// end in a browser that has no wallet extension (or when you'd rather not use
// your own). Load ethers first, then this file: it puts an EIP-1193 provider
// at window.ethereum that signs with a key made here and kept in this
// browser's localStorage.
//
// TESTNETS ONLY. The key sits in plain localStorage: never send real funds to it.
//
// The same key can be used on another page (another origin) by setting
// window.__burnerSecret before loading this file.
(function () {
  if (!window.ethers) throw new Error("load ethers before burner.js");
  var ethers = window.ethers;
  var RPC = {
    84532: "https://sepolia.base.org",
    11155111: "https://ethereum-sepolia-rpc.publicnode.com",
    1301: "https://sepolia.unichain.org",
    5318007: "https://lasna-rpc.rnk.dev/",
  };
  var KEY = "dv-burner-key";
  var secret = window.__burnerSecret || localStorage.getItem(KEY);
  if (!secret) secret = ethers.Wallet.createRandom().privateKey;
  localStorage.setItem(KEY, secret);
  var wallet = new ethers.Wallet(secret);
  var chainId = 84532;
  var providers = {};
  function provider(id) {
    if (!RPC[id]) throw Object.assign(new Error("unknown chain " + id), { code: 4902 });
    return (providers[id] = providers[id] || new ethers.JsonRpcProvider(RPC[id], id, { staticNetwork: true }));
  }

  window.ethereum = {
    isBurner: true,
    request: async function (args) {
      var method = args.method, params = args.params || [];
      switch (method) {
        case "eth_requestAccounts":
        case "eth_accounts":
          return [wallet.address.toLowerCase()];
        case "eth_chainId":
          return "0x" + chainId.toString(16);
        case "wallet_switchEthereumChain":
        case "wallet_addEthereumChain": {
          var id = parseInt(params[0].chainId, 16);
          provider(id);
          chainId = id;
          return null;
        }
        case "eth_sendTransaction": {
          var t = params[0];
          var tx = { data: t.data || "0x", value: t.value ? BigInt(t.value) : 0n };
          if (t.to) tx.to = t.to;
          var sent = await wallet.connect(provider(chainId)).sendTransaction(tx);
          return sent.hash;
        }
        default:
          return provider(chainId).send(method, params);
      }
    },
    on: function () {},
    removeListener: function () {},
  };

  /** For the page and for whoever drives it: the address, and balances on every chain. */
  window.burner = {
    address: wallet.address,
    secret: secret,
    balances: async function () {
      var out = {};
      for (var id in RPC) {
        try {
          out[id] = ethers.formatEther(await provider(Number(id)).getBalance(wallet.address));
        } catch (e) {
          out[id] = "error: " + (e.shortMessage || e.message);
        }
      }
      return out;
    },
  };
})();
