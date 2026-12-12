# Running a block-making node

Anyone can help run the chain. Nodes run it together in a **swarm**, with nobody in charge, and **no account key ever sits
on a server**. A node is a machine that copies, checks, stores and passes on blocks. It makes blocks only when its owner
licenses it from a wallet. Rewards go to the owner's account.

| | Checker (Guardian) | Block-making node |
|---|---|---|
| What it does | Copies and checks every block, and records a few times an hour which block it checked (free) | The same, and it is in the raffle for every block |
| Stake | 1 DZY or more | A license: at least the seat price (69 DZY at first, doubling at every 25 nodes), held for a term of 30 days to 5 years |
| Needs a public address | No | Yes: other nodes must reach it (`PUBLIC_URL`) |
| Keys on the machine | Its own checker key | Only its own node keys (ticket book, duty key), which own nothing |
| Pay | On days it was seen in 12 different hours and made fewer blocks than its share: 5% of every fee, shared by stake x time | 40% of every fee, by the blocks it made, paid to the owner's account |
| How | `node node/runner.mjs --payout <address>` (see [node.md](node.md)) | This page |

## How it works

- **The license.** The node makes its own keys and shows a license request (`GET /license` on the node). The owner approves
  it from a wallet with `node.register`: the stake is held for the term, and the node is listed on the chain. Only the
  owner's wallet ever signs anything that moves DZY. A stolen server holds nothing of value.
- **The raffle.** Who makes each block is drawn every 10 minutes from the licensed nodes that are online, by stake x time
  online, seeded by randomness the nodes reveal block by block. Each block is signed with a one-time key from the node's
  ticket book, so no signature can be reused.
- **Final.** A block is final once 12 more blocks by makers with more than two thirds of the power build on it. A payment
  is final when its block is.
- **Cheating.** Two blocks on one parent from one node, which any node can prove (`ticket.evidence`): the whole stake.
- **Vault payouts.** A licensed node may name its own vault key in its license. Payouts from the vaults on other chains
  are signed by the licensed nodes, each after checking the payout on its own copy of the chain; a vault pays only with
  more than two thirds of them.

`GET /heart` shows every node's stake, time online and chance at the next block; `GET /nodes` their check-ins;
`GET /exchange/signers` the vault signers.

## Before you start

- **A machine that stays on**, with **a public HTTPS address**: a server with a domain, a home computer behind a tunnel
  (for example Cloudflare Tunnel), or a Cloudflare Worker (this repository's node runs there too).
- **Node.js 24 or newer.** Nothing else to install.
- **In your wallet:** the seat price (`nextPlace` at `GET /heart`, 69 DZY or more) plus a little for the fee.

## Steps

1. Get the code:

   ```
   git clone https://github.com/dznye/DZY-Chain-Independent-Decentralized-Network dzy
   cd dzy
   ```

2. Copy [validator.env.example](validator.env.example) to `node.env` and fill in **your account's address** (not its
   secret) and the node's public address.

3. Start the node:

   ```
   node node/server.mjs --env node.env --data ./chain-data --host 0.0.0.0 --port 8787
   ```

   It copies and checks the chain from its peers, makes its own keys, and waits for a license.

   Or, in one line, with the runner (the peers come from the chain's own list):

   ```
   node node/runner.mjs --owner @yourname --public-url https://your-node.example.com
   ```

4. License it from your wallet. **The easy way:** wallet.dznye.com, **Run a node**: paste the node's address, the stake
   and the days, and sign with your PIN. The wallet reads the node's request, checks it names your account, and asks
   before moving a licence you already hold to it (`node.move`). The optional **sponsor** box names the account that
   helped you start (it must run a node itself): for the licence's first 365 days, a tenth of what this node earns goes
   to them, and the rest to you.

   By hand: its request is at `https://your-node.example.com/license`: a `node.register` with the node's keys filled in.
   Add the stake and the term (and `by`, a sponsor's address, if you have one), and sign it with your account:

   ```
   { "type": "node.register", "data": { ...the request's data..., "amount": 6900000000, "days": 1095 } }
   ```

   (`amount` is in DZY parts: 1 DZY = 100,000,000.) The node sees its license on the chain, checks in, and joins the
   raffle at the next draw.

5. Keep it running. On Linux, run it as a service (systemd: `Restart=always`). On Windows, a scheduled task at
   start-up with "restart on failure". Moving to a new machine: `node.move` from your wallet, with the new node's request.

Never run two copies of one node's data folder at once, and never restore an old copy while the other is running: two
blocks on one parent are punished with the whole stake.
