# DZY Chain

**An independent blockchain anyone can run from a laptop.** Payments land in a block within seconds and cost a tiny fraction of a cent. Names, tokens, creator payments and swaps with other chains are built in. Open to everyone: install a node and you're part of the network.

## Start in one line

```
# macOS / Linux
curl -fsSL https://chain.dznye.com/node/install.sh | sh

# Windows (PowerShell)
irm https://chain.dznye.com/node/windows.txt | iex
```

Or from this repository, with Node.js 24 and nothing else:

```
node node/runner.mjs
```

The node makes its own key, copies the chain and checks every block. Send it 1 DZY to stake and it starts earning. Add `--payout @yourname` to receive earnings in your wallet once a day.

## How it compares

| | Bitcoin | Ethereum | Solana | **DZY** |
|---|---|---|---|---|
| Run a full node | Hundreds of GB, a day or more to sync | Over 1 TB, specialised setup | Data-centre hardware | **Any laptop, synced in minutes** |
| Payment final | About an hour | About 13 minutes | Seconds | **12 blocks after its own, never reversed** |
| Typical fee | Cents to dollars | Cents to dollars | A fraction of a cent | **About $0.00002** |
| Names (@you) | No | Separate service | Separate service | **Built in** |
| Your own token | No | Write and audit a contract | Deploy a program | **One transaction** |
| Sell to fans, tips, editions | Apps on top | Apps on top | Apps on top | **Built in** |
| Swap with other chains | Bridges, exchanges | Bridges, exchanges | Bridges, exchanges | **One price in dollars; pay with USDC, USDT, ETH, BTC or SOL, or any token your wallet converts first** |
| Keys on servers | Miners hold none | Validators hold theirs | Validators hold theirs | **None: nodes are licensed from the owner's wallet** |
| What it needs | C++ toolchain | Several clients | Rust toolchain, big machines | **Node.js, no dependencies** |

- **Yours.** Keys never leave your device. Every node keeps the full history, so the chain lives on even if every website goes dark.
- **Cheap.** Fees are small enough for tips, subscriptions and a coffee.
- **Fast.** In a block within seconds; final 12 blocks later, for good.
- **Readable.** A few files of TypeScript, with every rule covered by tests.

## How DZY is bought and sold

DZY works like gold. There are 12,000,000 DZY, forever: none is ever made or destroyed. The chain gives DZY one price, in
dollars, set by the reserve behind it: you pay value in, you get the same value in DZY; you sell DZY back, the reserve pays
you value out, and those DZY wait to be bought again.

- **Pay with** the coins on the chain's list (today USDC, USDT, ETH, BTC and SOL), into vaults on their own chains. The list
  is upgraded by the chain as coins come and go. Anything else (any token on Solana or an Ethereum-style chain) is
  converted first, in your own wallet, into a coin on the list.
- **Coins that can fall** count 1% under their price, and one such coin may be at most 40% of the reserve, so a crash in one
  coin cannot drain the others.
- **Founder allocation.** The founder account (`@dzy`) holds 600,000 DZY (5% of the 12,000,000), set aside before launch: the 8,500 it
  bought, plus 591,500 moved once, at block 30,300, from the unsold pool of the sale. Nothing is made (nobody can mint or pay
  from the treasury), and this account's DZY cannot be sold into the reserve, so it cannot take the dollars buyers pay in. It is
  one account, public on the chain: `6653763632eb15f0e36df4f6710722e95ac555939df956aac01f1cf8f9341ac4`.
- **No personal contracts.** No locks, no loans, nothing that freezes DZY in one person's name. Locks made before
  block 28,975 were closed into the reserve at that block, their DZY back to their owners.

## How the network runs

Nodes run the chain together in a swarm, with nobody in charge. A node copies, checks, stores and passes on blocks; to
make blocks it needs a license from its owner's wallet (a stake held for a term). Who makes each block is a raffle by
stake x time online. No account key is ever on a server: a node holds only its own keys, which own nothing. See
`docs/validator.md`.

## Use it

- **Wallet:** [wallet.dznye.com](https://wallet.dznye.com): DZY, ETH, SOL, Bitcoin and dollar coins in one place, with a creator page and a shop.
- **Explorer:** [chain.dznye.com](https://chain.dznye.com)
- **Command line:** `node wallet/dzy.mjs help` and `node cli.mjs help`

## Build on it

Every node answers a plain JSON API (`docs/api.md`). Transactions are signed JSON (`docs/transactions.md`). Take payments, read names and balances, or sell items with a few HTTP calls. No SDK needed.

## Tests

`npm test`, or `node <file>` for any `*.test.mjs`.

## License

MIT. See `LICENSE`.
