// Builds deploy/index.html: a page that deploys every contract from a browser
// wallet, one signature at a time. No private key is typed or stored anywhere.
//
//   npm run deploy-page      (compiles, builds this page, and serves it on :4100)
//
// The page keeps what it deployed in the browser's localStorage, so it can be
// closed and opened again halfway through.
const fs = require("fs");
const path = require("path");

const art = (name) => {
  const file = path.join(__dirname, "..", "artifacts", "contracts", `${name}.sol`, `${name}.json`);
  return JSON.parse(fs.readFileSync(file, "utf8")).bytecode;
};

const bytecode = {
  LotLocker: art("LotLocker"),
  VaultOutcomes: art("VaultOutcomes"),
  VaultReactor: art("VaultReactor"),
  DemoNFT: art("DemoNFT"),
};

// Four-byte selectors of the few calls the page makes after deploying.
const { id } = require("ethers");
const sel = (sig) => id(sig).slice(0, 10);
const selectors = { setReactor: sel("setReactor(address)"), mint: sel("mint()"), reporter: sel("reporter()") };

const template = fs.readFileSync(path.join(__dirname, "page.html"), "utf8");
const out = template.replace("/*BYTECODE*/ {}", JSON.stringify(bytecode)).replace("/*SELECTORS*/ {}", JSON.stringify(selectors));
fs.writeFileSync(path.join(__dirname, "index.html"), out);
// For ?burner (burner.js): ethers, served next to the page so nothing comes from a CDN.
const ethersDir = path.join(__dirname, "..", "node_modules", "ethers");
fs.copyFileSync(path.join(ethersDir, "dist", "ethers.umd.min.js"), path.join(__dirname, "ethers.umd.min.js"));
console.log("deploy/index.html written. Open http://localhost:4100 with your wallet extension.");
